/**
 * `worker-task` 的根模块。
 *
 * 分层约束（工程规范 §2）：接口层只做路由与鉴权，用例在应用层，
 * 领域规则在 domain 层（纯 TS），外部客户端在 infrastructure 层。
 *
 * ## 这个进程是干什么的
 *
 * 它是**平台的异步任务执行器**：把 `tasks` 表里 `pending` 的任务跑完。
 *
 * ```text
 *   枚举租户 → 逐租户：取 pending → 逐个：抢占（乐观锁）→ 按锁定部署调用 → 写终态 → 释放额度
 * ```
 *
 * ## 为什么它**独立成进程**
 *
 * 本地形态里异步任务由 **api 进程内**的轮询器执行
 * （`PLATFORM_TASK_POLLER_ENABLED=true`）；生产把它拆成独立 Deployment，
 * api 侧置 `false`（[部署拓扑 §1](../../../../docs/engineering/deployment-topology.md)）。
 * 拆开的理由与 `worker-health` 一样：异步任务可能跑很久（智能体侧的耗时），
 * 与 api 同进程会占用在线请求的资源；而 `worker-task` 需要**独立扩缩容**
 * （扩容维度：在途任务数）。
 *
 * ## 领域逻辑**不在**这个进程里
 *
 * 轮询与执行的规则住在 `@agentvisor/task-runtime` 包里
 * （`apps/` 之间禁止互相依赖，ES-04；两份执行器等于没有执行器）。
 * 这个进程只负责**装配**与**按节奏触发**。
 *
 * ## 它不监听 HTTP
 *
 * worker 没有对外接口：`main.ts` 用 `createApplicationContext` 起进程，
 * 生命周期由编排平台 / K8s 管理。
 *
 * ## 三条纪律落在哪
 *
 * | 纪律                          | 落点                                          |
 * | ----------------------------- | --------------------------------------------- |
 * | **终态不可转出**              | `TaskExecutionService` 的乐观锁迁移（C-105）  |
 * | **执行目标不漂移**            | `TaskExecutionService` 按 `deployment_id` 执行（C-109） |
 * | **额度只释放一次**            | 迁移成功才释放水位（RQ-19）                    |
 */

import { Module } from "@nestjs/common";
import type { Pool } from "pg";
import {
  AgentInvocationService,
  HttpOutboundAgentClient,
  LocalEnvelopeCipher,
  PostgresOutboundCredentialResolver,
  VaultTransitEnvelopeCipher,
  type SecretCipher,
} from "@agentvisor/agent-runtime";
import {
  LazyRedisCounterClient,
  PostgresCallRecordRepository,
  PostgresInvocationTargetRepository,
  RedisInvocationCounter,
  AdapterRuntimeClient,
  type RedisCounterClient,
} from "@agentvisor/agent-runtime/infrastructure";
import { loadConfig, resolveRedisUrl, resolveS3Config, type BaseEnv } from "@agentvisor/config";
import { createPoolFromEnv } from "@agentvisor/db";
import { PostgresTenantDirectoryRepository } from "@agentvisor/health/infrastructure";
import { createLogger } from "@agentvisor/logger";
import { TaskExecutionService, TaskPoller } from "@agentvisor/task-runtime/application";
import {
  PostgresTaskRepository,
  S3TaskResultStore,
  TaskPollerScheduler,
  type TaskSchedulerLogger,
} from "@agentvisor/task-runtime/infrastructure";

import { DatabasePoolLifecycle } from "./database-pool.lifecycle";
import { RedisClientLifecycle } from "./redis-client.lifecycle";

/** 连接池的注入令牌。 */
export const DATABASE_POOL = "AGENTVISOR_DATABASE_POOL";

/** 信封加密器的注入令牌（`KMS_PROVIDER` 决定具体实现）。 */
export const SECRET_CIPHER = "AGENTVISOR_SECRET_CIPHER";

/**
 * 限流计数器的 Redis 客户端令牌。
 *
 * `RedisCounterClient` 是**接口**——TypeScript 的 `interface` 在编译期被擦除，
 * 不能直接当 NestJS 的注入令牌用。所以给一个显式的字符串令牌。
 */
export const REDIS_COUNTER_CLIENT = "AGENTVISOR_REDIS_COUNTER_CLIENT";

/** 轮询调度器日志的注入令牌。 */
export const SCHEDULER_LOGGER = "AGENTVISOR_WORKER_TASK_LOGGER";

/**
 * 读取并校验配置。
 *
 * **fail fast（CF-02）**：配置缺失 / 非法就在模块初始化时炸，
 * 而不是等第一个任务取出来才炸。
 */
function loadEnvOrThrow(): BaseEnv {
  const config = loadConfig();
  if (!config.ok) {
    throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
  }
  return config.env;
}

/**
 * 装配"平台 → 适配器宿主"的内部 RPC 客户端。
 *
 * **fail fast（CF-02）**：内部令牌缺失就在启动时炸。
 * 异步任务也可能按 `adapted` 部署执行（执行目标由受理时的路由决定），
 * 令牌配错却拖到"某个任务跑起来才 401"是最难查的一种故障。
 */
function buildAdapterRuntimeClient(): AdapterRuntimeClient {
  const env = loadEnvOrThrow();
  const internalToken = env.AUTH_INTERNAL_TOKEN;
  if (internalToken === undefined || internalToken.length === 0) {
    throw new Error(
      "缺少必填配置项 AUTH_INTERNAL_TOKEN（来源：密钥服务，见 docs/operations/config-env.md）",
    );
  }
  return new AdapterRuntimeClient({
    baseUrl: env.PLATFORM_ADAPTER_RUNTIME_URL,
    internalToken,
  });
}

/**
 * 按 `KMS_PROVIDER` 构造信封加密器。
 *
 * 出向凭证的**解封**只发生在这个进程里——任务执行时要拿部署的凭证去调智能体，
 * 而任务执行**只在** worker 侧发生（api 侧只受理）。所以 worker 必须能解封。
 *
 * `local` 走主密钥文件（KEK 仍**从不离开本进程**）；
 * `vault` 走 Transit（KEK 在 Vault 里，业务明文不出进程）。
 */
function buildSecretCipher(): SecretCipher {
  const env = loadEnvOrThrow();
  if (env.KMS_PROVIDER === "local") {
    const masterKeyFile = env.KMS_LOCAL_MASTER_KEY_FILE;
    if (masterKeyFile === undefined) {
      throw new Error(
        "缺少必填配置项 KMS_LOCAL_MASTER_KEY_FILE（KMS_PROVIDER=local 时必填；见 docs/operations/config-env.md §8）",
      );
    }
    return new LocalEnvelopeCipher({
      kekId: env.KMS_VAULT_TRANSIT_KEY,
      masterKeyFile,
    });
  }

  const addr = env.KMS_VAULT_ADDR;
  if (addr === undefined) {
    throw new Error(
      "缺少必填配置项 KMS_VAULT_ADDR（KMS_PROVIDER=vault 时必填；见 docs/operations/config-env.md §8）",
    );
  }
  return new VaultTransitEnvelopeCipher({
    addr,
    transitKey: env.KMS_VAULT_TRANSIT_KEY,
    authMethod: env.KMS_VAULT_AUTH_METHOD,
    roleId: env.KMS_VAULT_ROLE_ID,
    secretId: env.KMS_VAULT_SECRET_ID,
    token: env.KMS_VAULT_TOKEN,
  });
}

@Module({
  imports: [],
  controllers: [],
  providers: [
    // ---- 基础设施 ----
    {
      provide: DATABASE_POOL,
      useFactory: (): Pool => createPoolFromEnv("agentvisor-worker-task"),
    },
    {
      provide: SECRET_CIPHER,
      useFactory: (): SecretCipher => buildSecretCipher(),
    },
    {
      provide: SCHEDULER_LOGGER,
      useFactory: (): TaskSchedulerLogger => createLogger({ service: "agentvisor-worker-task" }),
    },
    // Redis 客户端是**惰性**连接的：Redis 不可用时 worker 照样能启动，
    // 真正的问题是每次水位释放返回 `50002`（fail-closed，RQ-10）。
    {
      provide: REDIS_COUNTER_CLIENT,
      useFactory: (): RedisCounterClient =>
        new LazyRedisCounterClient(resolveRedisUrl(loadEnvOrThrow())),
    },

    // ---- 出向调用的端口实现 ----
    {
      provide: PostgresInvocationTargetRepository,
      useFactory: (pool: Pool): PostgresInvocationTargetRepository =>
        new PostgresInvocationTargetRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresOutboundCredentialResolver,
      useFactory: (pool: Pool, cipher: SecretCipher): PostgresOutboundCredentialResolver =>
        new PostgresOutboundCredentialResolver(pool, cipher),
      inject: [DATABASE_POOL, SECRET_CIPHER],
    },
    {
      provide: HttpOutboundAgentClient,
      useFactory: (): HttpOutboundAgentClient => new HttpOutboundAgentClient(),
    },
    {
      provide: PostgresCallRecordRepository,
      useFactory: (pool: Pool): PostgresCallRecordRepository =>
        new PostgresCallRecordRepository(pool),
      inject: [DATABASE_POOL],
    },
    /**
     * 水位计（**释放** D4 的在途任务额度）。
     *
     * 键前缀必须与 api 侧**完全一致**（`RATE_LIMIT_REDIS_KEY_PREFIX`）：
     * 受理时 api 加的水位，只有用同一个键前缀减回去才等于零。
     */
    {
      provide: RedisInvocationCounter,
      useFactory: (client: RedisCounterClient): RedisInvocationCounter =>
        new RedisInvocationCounter(client, loadEnvOrThrow().RATE_LIMIT_REDIS_KEY_PREFIX),
      inject: [REDIS_COUNTER_CLIENT],
    },

    // ---- 任务的端口实现 ----
    {
      provide: PostgresTaskRepository,
      useFactory: (pool: Pool): PostgresTaskRepository => new PostgresTaskRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresTenantDirectoryRepository,
      useFactory: (pool: Pool): PostgresTenantDirectoryRepository =>
        new PostgresTenantDirectoryRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: S3TaskResultStore,
      useFactory: (): S3TaskResultStore => new S3TaskResultStore(resolveS3Config(loadEnvOrThrow())),
    },

    // ---- 出向调用切片的应用服务 ----
    // 它**结构化**地满足 `TaskInvocationGateway`（ES-14：垂直切片之间不互相依赖）。
    {
      provide: AdapterRuntimeClient,
      useFactory: (): AdapterRuntimeClient => buildAdapterRuntimeClient(),
    },
    {
      provide: AgentInvocationService,
      useFactory: (
        targets: PostgresInvocationTargetRepository,
        credentials: PostgresOutboundCredentialResolver,
        client: HttpOutboundAgentClient,
        callRecords: PostgresCallRecordRepository,
        adapted: AdapterRuntimeClient,
      ): AgentInvocationService =>
        new AgentInvocationService(targets, credentials, client, callRecords, adapted),
      inject: [
        PostgresInvocationTargetRepository,
        PostgresOutboundCredentialResolver,
        HttpOutboundAgentClient,
        PostgresCallRecordRepository,
        AdapterRuntimeClient,
      ],
    },

    // ---- 任务切片的应用服务 ----
    {
      provide: TaskExecutionService,
      useFactory: (
        invocation: AgentInvocationService,
        tasks: PostgresTaskRepository,
        counters: RedisInvocationCounter,
        results: S3TaskResultStore,
      ): TaskExecutionService => new TaskExecutionService(invocation, tasks, counters, results),
      inject: [
        AgentInvocationService,
        PostgresTaskRepository,
        RedisInvocationCounter,
        S3TaskResultStore,
      ],
    },
    {
      provide: TaskPoller,
      useFactory: (
        directory: PostgresTenantDirectoryRepository,
        tasks: PostgresTaskRepository,
        executor: TaskExecutionService,
      ): TaskPoller =>
        new TaskPoller(directory, tasks, executor, {
          batchSize: loadEnvOrThrow().PLATFORM_TASK_POLL_BATCH_SIZE,
        }),
      inject: [PostgresTenantDirectoryRepository, PostgresTaskRepository, TaskExecutionService],
    },
    {
      provide: TaskPollerScheduler,
      useFactory: (runner: TaskPoller, logger: TaskSchedulerLogger): TaskPollerScheduler =>
        new TaskPollerScheduler(
          runner,
          loadEnvOrThrow().PLATFORM_TASK_POLL_INTERVAL_SEC * 1000,
          logger,
        ),
      inject: [TaskPoller, SCHEDULER_LOGGER],
    },

    // ---- 生命周期 ----
    {
      provide: DatabasePoolLifecycle,
      useFactory: (pool: Pool): DatabasePoolLifecycle => new DatabasePoolLifecycle(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: RedisClientLifecycle,
      useFactory: (client: RedisCounterClient): RedisClientLifecycle =>
        new RedisClientLifecycle(client),
      inject: [REDIS_COUNTER_CLIENT],
    },
  ],
})
export class AppModule {}

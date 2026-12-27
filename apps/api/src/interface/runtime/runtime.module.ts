/**
 * 运行期模块（接口层）：同步 / 异步 / 流式调用与任务查询、取消。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `invokeAgent` / `invokeAgentStream` /
 *     `getTask` / `cancelTask`；
 *   - `docs/contracts/api-index.md` §2（端点矩阵）、AI-02（C 类路径反查）、
 *     AI-21（任务失败也返回 200）；
 *   - `docs/contracts/stream-async.md` §1 ~ §10；
 *   - `docs/security/rate-quota.md` §2 / §4（D1 ~ D6 与计数口径）；
 *   - `docs/engineering/deployment-topology.md` §1（本地由 api 进程内的轮询器
 *     执行异步任务；生产由 `worker-task` 独立承担，api 侧关掉轮询）。
 *
 * ## 依赖方向
 *
 * ```text
 * interface/runtime ──依赖──▶ application/runtime（端口 + 用例）
 *        │                            │
 *        └──────────────┬─────────────┘
 *                       ▼
 *              infrastructure/runtime（实现）
 * ```
 *
 * ## 三条装配纪律
 *
 *   ① **配置在装配期读取**（CF-02：fail fast）——限流阈值、批量大小、轮询开关
 *      全部来自配置，配置缺失就在启动时炸，而不是等第一个请求；
 *   ② **共享装配单例**——`PRINCIPAL_RESOLVER` / `AuthorizationService` 来自
 *      `AgentsModule`，`ProjectScopeResolverRegistry` 来自全局的
 *      `ProjectScopeModule`：同一个请求在不同端点上必须被解析成同一个主体、
 *      反查到同一个项目；
 *   ③ **依赖方向单一**——接口层不 import 任何 `pg` / `fetch` / `redis`，
 *      具体实现全部由 `InfrastructureModule` 提供。
 */

import { Module } from "@nestjs/common";
import {
  HttpOutboundAgentClient,
  PostgresOutboundCredentialResolver,
  AgentInvocationService,
} from "@agentvisor/agent-runtime";
import { loadConfig, type BaseEnv } from "@agentvisor/config";

import {
  InvokeAgentUseCase,
  type InvokeAgentOptions,
} from "../../application/runtime/invoke-agent.usecase";
import {
  StreamInvokeAgentUseCase,
  type StreamInvokeOptions,
} from "../../application/runtime/stream-invoke.usecase";
import {
  CancelTaskUseCase,
  GetTaskUseCase,
  type TaskQueryOptions,
} from "../../application/runtime/task.usecase";
import { DebugAgentUseCase } from "../../application/runtime/debug-agent.usecase";
import { TaskExecutionService, TaskPoller } from "@agentvisor/task-runtime/application";
import { PollingTaskDispatcher } from "../../application/runtime/task-dispatcher";
import { AgentTaskCancellationDispatcher } from "../../application/runtime/task-cancellation.dispatcher";
import { PlatformTaskSchedulerLogger } from "../../infrastructure/runtime/platform-task-scheduler.logger";
import {
  PostgresCallRecordRepository,
  PostgresInvocationTargetRepository,
  RedisInvocationCounter,
  AdapterRuntimeClient,
} from "@agentvisor/agent-runtime/infrastructure";
import {
  PostgresTaskRepository,
  PostgresTaskScopeResolver,
  S3TaskResultStore,
  TaskPollerScheduler,
} from "@agentvisor/task-runtime/infrastructure";
import { InfrastructureModule } from "../../infrastructure/infrastructure.module";
import { PostgresIdempotencyStore } from "../../infrastructure/registration/postgres-idempotency.store";
import { PostgresTenantDirectoryRepository } from "@agentvisor/health/infrastructure";
import { AgentsModule } from "../agents/agents.module";
import { ProjectScopeModule } from "../http/project-scope.module";
import { ProjectScopeResolverRegistry } from "../http/project-scope";
import { InvokeController } from "./invoke.controller";
import { DebugController } from "./debug.controller";
import { TaskController } from "./task.controller";
import { TaskProjectScopeResolver } from "./task-project-scope";
import { TaskScopeRegistration } from "./task-scope-registration";

/**
 * 轮询周期（毫秒）。
 *
 * 这是**节奏常量**而不是环境变量：轮询器在本地承担异步任务执行，
 * 1 秒一轮足够让"受理 → 执行"的延迟落在秒级；真正的执行延迟由
 * `PLATFORM_TASK_POLLER_ENABLED=false`（生产改由 `worker-task` 承担）决定，
 * 而不是靠调这个数字（`worker-health` 的裁决器与探测也是同样的处理）。
 */
const TASK_POLL_INTERVAL_MS = 1_000;

/**
 * 读取并校验配置。
 *
 * **fail fast（CF-02）**：配置缺失 / 非法就在模块初始化时炸。
 */
function loadEnvOrThrow(): BaseEnv {
  const config = loadConfig();
  if (!config.ok) {
    throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
  }
  return config.env;
}

/** 同步 / 异步调用的限流参数（`docs/security/rate-quota.md` §2）。 */
function invokeOptions(env: BaseEnv): InvokeAgentOptions {
  return {
    projectQps: env.RATE_LIMIT_PROJECT_QPS,
    agentQps: env.RATE_LIMIT_AGENT_QPS,
    maxInflightStreams: env.RATE_LIMIT_STREAM_CONNECTIONS_PER_PROJECT,
    maxInflightTasks: env.RATE_LIMIT_ASYNC_TASKS_PER_PROJECT,
    maxPayloadBytes: env.PLATFORM_MAX_PAYLOAD_BYTES,
    rateWindowSeconds: env.RATE_LIMIT_WINDOW_SEC,
  };
}

/** 流式调用的限流参数（`docs/security/rate-quota.md` §2）。 */
function streamOptions(env: BaseEnv): StreamInvokeOptions {
  return {
    projectQps: env.RATE_LIMIT_PROJECT_QPS,
    agentQps: env.RATE_LIMIT_AGENT_QPS,
    maxStreamConnections: env.RATE_LIMIT_STREAM_CONNECTIONS_PER_PROJECT,
    maxPayloadBytes: env.PLATFORM_MAX_PAYLOAD_BYTES,
    rateWindowSeconds: env.RATE_LIMIT_WINDOW_SEC,
  };
}

/** 任务查询 / 取消的限流参数。 */
function taskOptions(env: BaseEnv): TaskQueryOptions {
  return {
    projectQps: env.RATE_LIMIT_PROJECT_QPS,
    rateWindowSeconds: env.RATE_LIMIT_WINDOW_SEC,
    maxInflightTasks: env.RATE_LIMIT_ASYNC_TASKS_PER_PROJECT,
  };
}

/**
 * 装配"平台 → 适配器宿主"的内部 RPC 客户端。
 *
 * **fail fast（CF-02）**：内部令牌缺失就在启动时炸，而不是等到第一次
 * `adapted` 调用才 401——那会让"平台起不来"与"令牌配错了"两件事混在一起。
 *
 * 令牌在 `docs/operations/config-env.md` 里是"⛔ 必填 / 全进程"——
 * 它是平台内部服务之间的令牌，不是某个端点的凭据。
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

@Module({
  // `ProjectScopeModule` 是 `@Global()`：反查注册表全进程一个实例。
  // `AgentsModule` 提供共享的认证 / 授权装配。
  imports: [InfrastructureModule, AgentsModule, ProjectScopeModule],
  controllers: [InvokeController, TaskController, DebugController],
  providers: [
    // ---- 出向调用的应用服务 ----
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

    // ---- 调用用例 ----
    {
      provide: InvokeAgentUseCase,
      useFactory: (
        invocation: AgentInvocationService,
        counters: RedisInvocationCounter,
        tasks: PostgresTaskRepository,
        dispatcher: PollingTaskDispatcher,
        idempotency: PostgresIdempotencyStore,
      ): InvokeAgentUseCase =>
        new InvokeAgentUseCase(
          invocation,
          counters,
          tasks,
          dispatcher,
          idempotency,
          invokeOptions(loadEnvOrThrow()),
        ),
      inject: [
        AgentInvocationService,
        RedisInvocationCounter,
        PostgresTaskRepository,
        PollingTaskDispatcher,
        PostgresIdempotencyStore,
      ],
    },
    {
      provide: DebugAgentUseCase,
      useFactory: (invoke: InvokeAgentUseCase): DebugAgentUseCase => new DebugAgentUseCase(invoke),
      inject: [InvokeAgentUseCase],
    },
    {
      provide: StreamInvokeAgentUseCase,
      useFactory: (
        invocation: AgentInvocationService,
        counters: RedisInvocationCounter,
        callRecords: PostgresCallRecordRepository,
      ): StreamInvokeAgentUseCase =>
        new StreamInvokeAgentUseCase(
          invocation,
          counters,
          callRecords,
          streamOptions(loadEnvOrThrow()),
        ),
      inject: [AgentInvocationService, RedisInvocationCounter, PostgresCallRecordRepository],
    },

    // ---- 任务用例 ----
    {
      provide: GetTaskUseCase,
      useFactory: (
        tasks: PostgresTaskRepository,
        scopes: PostgresTaskScopeResolver,
        counters: RedisInvocationCounter,
      ): GetTaskUseCase =>
        new GetTaskUseCase(tasks, scopes, counters, taskOptions(loadEnvOrThrow())),
      inject: [PostgresTaskRepository, PostgresTaskScopeResolver, RedisInvocationCounter],
    },
    {
      provide: CancelTaskUseCase,
      useFactory: (
        tasks: PostgresTaskRepository,
        scopes: PostgresTaskScopeResolver,
        cancellation: AgentTaskCancellationDispatcher,
        counters: RedisInvocationCounter,
      ): CancelTaskUseCase =>
        new CancelTaskUseCase(tasks, scopes, cancellation, counters, taskOptions(loadEnvOrThrow())),
      inject: [
        PostgresTaskRepository,
        PostgresTaskScopeResolver,
        AgentTaskCancellationDispatcher,
        RedisInvocationCounter,
      ],
    },

    // ---- 取消传导（C-42）----
    {
      provide: AgentTaskCancellationDispatcher,
      useFactory: (
        tasks: PostgresTaskRepository,
        invocation: AgentInvocationService,
      ): AgentTaskCancellationDispatcher => new AgentTaskCancellationDispatcher(tasks, invocation),
      inject: [PostgresTaskRepository, AgentInvocationService],
    },

    // ---- 异步任务的执行与轮询 ----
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
      useFactory: (runner: TaskPoller, logger: PlatformTaskSchedulerLogger): TaskPollerScheduler =>
        new TaskPollerScheduler(runner, TASK_POLL_INTERVAL_MS, logger, {
          // 生产由 `worker-task` 独立承担时，api 侧不轮询（部署拓扑 §1）。
          enabled: loadEnvOrThrow().PLATFORM_TASK_POLLER_ENABLED,
        }),
      inject: [TaskPoller, PlatformTaskSchedulerLogger],
    },
    {
      provide: PollingTaskDispatcher,
      useFactory: (scheduler: TaskPollerScheduler): PollingTaskDispatcher =>
        new PollingTaskDispatcher(scheduler),
      inject: [TaskPollerScheduler],
    },

    // ---- C 类路径的归属反查（AI-02）----
    {
      provide: TaskProjectScopeResolver,
      useFactory: (scopes: PostgresTaskScopeResolver): TaskProjectScopeResolver =>
        new TaskProjectScopeResolver(scopes),
      inject: [PostgresTaskScopeResolver],
    },
    {
      provide: TaskScopeRegistration,
      useFactory: (
        registry: ProjectScopeResolverRegistry,
        resolver: TaskProjectScopeResolver,
      ): TaskScopeRegistration => new TaskScopeRegistration(registry, resolver),
      inject: [ProjectScopeResolverRegistry, TaskProjectScopeResolver],
    },
  ],
  exports: [
    // 执行器与轮询器：生产拆出 `worker-task` 进程时需要复用（部署拓扑 §1）。
    TaskExecutionService,
    TaskPoller,
    TaskPollerScheduler,
  ],
})
export class RuntimeModule {}

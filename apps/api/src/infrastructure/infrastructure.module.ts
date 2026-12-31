/**
 * 基础设施层模块（仓储实现、外部客户端）。
 *
 * ## 为什么单独一个模块
 *
 * 四层架构里，`infrastructure` 是**唯一**允许碰数据库驱动与外部系统的层
 * （工程规范 ES-12）。把它收进一个模块的好处是：
 *
 *   ① 接口层与用例层**只依赖端口**（application 层的 interface），
 *      不需要知道 PostgreSQL 存在；
 *   ② 换实现（换成别的数据库、换成内存假实现做测试）只需要改这一个模块；
 *   ③ 依赖方向在模块边界上就是**单向**的，环依赖在编译期就会暴露。
 *
 * ## 装配原则
 *
 * 所有需要**运行时配置**的依赖都在这里用工厂函数构造，
 * 工厂在**模块初始化时**执行一次——配置缺失要在启动时就炸，
 * 而不是等到第一个请求打进来才炸（CF-02：fail fast）。
 */

import { Global, Module } from "@nestjs/common";
import type { Pool } from "pg";
import { loadConfig, resolveRedisUrl, resolveS3Config, type BaseEnv } from "@agentvisor/config";
import { createPoolFromEnv } from "@agentvisor/db";
import {
  HttpOutboundAgentClient,
  LocalEnvelopeCipher,
  PostgresOutboundCredentialResolver,
  VaultTransitEnvelopeCipher,
  type SecretCipher,
} from "@agentvisor/agent-runtime";
import {
  HttpHealthProber,
  PostgresAgentInstanceRepository,
  PostgresHealthEvidenceRepository,
  PostgresTenantDirectoryRepository,
} from "@agentvisor/health/infrastructure";

import { AUDIT_SINK } from "../application/audit/audit-sink";
import { PostgresAuthorizationRepository } from "./authorization/postgres-authorization.repository";
import { PostgresAuditSink } from "./audit/postgres-audit-sink";
import { Argon2AgentKeyIssuer } from "./credentials/agent-key-issuer";
import { Argon2BootstrapKeyIssuer } from "./credentials/bootstrap-key-issuer";
import { PostgresAgentHeartbeatSource } from "./credentials/postgres-agent-heartbeat-source";
import { PostgresBootstrapCredentialRepository } from "./credentials/postgres-bootstrap-credential.repository";
import { PostgresCredentialDirectory } from "./credentials/postgres-credential-directory";
import { PostgresInboundCredentialRepository } from "./credentials/postgres-inbound-credential.repository";
import { PostgresOutboundCredentialRepository } from "./credentials/postgres-outbound-credential.repository";
import { RandomOutboundKeyIssuer } from "./credentials/random-outbound-key-issuer";
import { PostgresInboundCredentialStore } from "./identity/postgres-inbound-credential.store";
import { PostgresAgentProjectScopeRepository } from "./health/postgres-agent-project-scope.repository";
import {
  PostgresAlertRepository,
  PostgresAlertScopeResolver,
} from "./alerting/postgres-alert.repository";
import {
  PostgresAlertRuleRepository,
  PostgresAlertTargetResolver,
} from "./alerting/postgres-alert-rule.repository";
import { PostgresAuditEventQueryRepository } from "./observability/postgres-audit-event.repository";
import { PostgresAgentCapabilityScopeRepository } from "./observability/postgres-agent-capability-scope.repository";
import { PostgresProjectOverviewRepository } from "./observability/postgres-project-overview.repository";
import { PostgresTopologyRepository } from "./observability/postgres-topology.repository";
import { LokiLogQuery } from "./observability/loki-log-query";
import { PrometheusMetricQuery } from "@agentvisor/metrics";
import { PostgresAgentCatalogRepository } from "./catalog/postgres-agent-catalog.repository";
import { PostgresConfigRepository } from "./config/postgres-config.repository";
import { PostgresEventRepository } from "./events/postgres-event.repository";
import { PostgresDeploymentRepository } from "./lifecycle/postgres-deployment.repository";
import { PostgresVersionLifecycleRepository } from "./lifecycle/postgres-version-lifecycle.repository";
import { PostgresIdempotencyStore } from "./registration/postgres-idempotency.store";
import { PostgresRegistrationRepository } from "./registration/postgres-registration.repository";
import {
  PostgresEnvironmentReferenceCounter,
  PostgresEnvironmentRepository,
} from "./projects/postgres-environment.repository";
import { PostgresMemberRepository } from "./projects/postgres-member.repository";
import {
  PostgresPlatformSettingsReader,
  PostgresProjectProvisioner,
  PostgresProjectRepository,
} from "./projects/postgres-project.repository";
import { PlatformTaskSchedulerLogger } from "./runtime/platform-task-scheduler.logger";
import {
  LazyRedisCounterClient,
  PostgresCallRecordRepository,
  PostgresCallTraceScopeResolver,
  PostgresInvocationTargetRepository,
  RedisInvocationCounter,
  type RedisCounterClient,
} from "@agentvisor/agent-runtime/infrastructure";
import {
  PostgresTaskRepository,
  PostgresTaskScopeResolver,
  S3TaskResultStore,
} from "@agentvisor/task-runtime/infrastructure";

/** 连接池的注入令牌。 */
export const DATABASE_POOL = "AGENTVISOR_DATABASE_POOL";

/** 认证 pepper 的注入令牌（argon2id 与 HMAC 共用同一把 pepper）。 */
export const AUTH_PEPPER = "AGENTVISOR_AUTH_PEPPER";

/** 信封加密器的注入令牌（`KMS_PROVIDER` 决定具体实现）。 */
export const SECRET_CIPHER = "AGENTVISOR_SECRET_CIPHER";

/**
 * 限流计数器的 Redis 客户端令牌。
 *
 * `RedisCounterClient` 是**接口**——TypeScript 的 `interface` 在编译期被擦除，
 * 不能直接当 NestJS 的注入令牌用（`@Inject(RedisCounterClient)` 会编译成
 * `undefined`）。所以给一个显式的字符串令牌。
 */
export const REDIS_COUNTER_CLIENT = "AGENTVISOR_REDIS_COUNTER_CLIENT";

/**
 * 读取并校验配置。
 *
 * **fail fast（CF-02）**：配置缺失 / 非法就在模块初始化时炸，
 * 而不是等到第一个请求打进来才炸。
 */
function loadEnvOrThrow(): BaseEnv {
  const config = loadConfig();
  if (!config.ok) {
    throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
  }
  return config.env;
}

/**
 * 读取认证 pepper。
 *
 * **没有它平台无法校验任何一把凭证**——但它不是"可选功能"，
 * 所以这里 fail fast：模块初始化时直接抛错，而不是让所有请求都变成
 * "Agent Key 无效"（那种故障排查起来要命）。
 */
function requireAuthPepper(): string {
  const config = loadConfig();
  if (!config.ok) {
    throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
  }
  const pepper = config.env.AUTH_AGENT_KEY_PEPPER;
  if (pepper === undefined || pepper.length < 32) {
    throw new Error(
      "缺少必填配置项 AUTH_AGENT_KEY_PEPPER（≥32 字节；来源：密钥服务，见 docs/operations/config-env.md §9）",
    );
  }
  return pepper;
}

/**
 * 按 `KMS_PROVIDER` 构造信封加密器。
 *
 * **fail fast（CF-02）**：配置不全就在模块初始化时炸，
 * 而不是等到第一个请求要建凭证时才炸——那时候报错的是"密钥服务不可用"，
 * 排查起来要绕一大圈。
 *
 * `local` 走主密钥文件（KEK 仍**从不离开本进程**）；
 * `vault` 走 Transit（KEK 在 Vault 里，业务明文不出进程）。
 */
function buildSecretCipher(): SecretCipher {
  const config = loadConfig();
  if (!config.ok) {
    throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
  }
  if (config.env.KMS_PROVIDER === "local") {
    const masterKeyFile = config.env.KMS_LOCAL_MASTER_KEY_FILE;
    if (masterKeyFile === undefined) {
      throw new Error(
        "缺少必填配置项 KMS_LOCAL_MASTER_KEY_FILE（KMS_PROVIDER=local 时必填；见 docs/operations/config-env.md §8）",
      );
    }
    return new LocalEnvelopeCipher({
      kekId: config.env.KMS_VAULT_TRANSIT_KEY,
      masterKeyFile,
    });
  }

  const addr = config.env.KMS_VAULT_ADDR;
  if (addr === undefined) {
    throw new Error(
      "缺少必填配置项 KMS_VAULT_ADDR（KMS_PROVIDER=vault 时必填；见 docs/operations/config-env.md §8）",
    );
  }
  return new VaultTransitEnvelopeCipher({
    addr,
    transitKey: config.env.KMS_VAULT_TRANSIT_KEY,
    authMethod: config.env.KMS_VAULT_AUTH_METHOD,
    roleId: config.env.KMS_VAULT_ROLE_ID,
    secretId: config.env.KMS_VAULT_SECRET_ID,
    token: config.env.KMS_VAULT_TOKEN,
  });
}

@Global()
@Module({
  providers: [
    {
      provide: DATABASE_POOL,
      useFactory: (): Pool => createPoolFromEnv("agentvisor-api"),
    },
    {
      provide: AUTH_PEPPER,
      useFactory: (): string => requireAuthPepper(),
    },
    {
      provide: PostgresInboundCredentialStore,
      useFactory: (pool: Pool, pepper: string): PostgresInboundCredentialStore =>
        new PostgresInboundCredentialStore(pool, pepper),
      inject: [DATABASE_POOL, AUTH_PEPPER],
    },
    {
      provide: PostgresAuthorizationRepository,
      useFactory: (pool: Pool): PostgresAuthorizationRepository =>
        new PostgresAuthorizationRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresAuditSink,
      useFactory: (pool: Pool): PostgresAuditSink => new PostgresAuditSink(pool),
      inject: [DATABASE_POOL],
    },
    {
      // 端口令牌 → 具体实现（与 `PROJECT_REPOSITORY` 同一套办法）。
      // Guard 注入的是 `AuditSink` **接口**，TypeScript 的 `import type` 会被擦除，
      // 反射元数据里只剩 `Object`——NestJS 拿它当令牌会失败，
      // 所以接口层一律用这个字符串令牌。
      provide: AUDIT_SINK,
      useExisting: PostgresAuditSink,
    },
    {
      provide: PostgresIdempotencyStore,
      useFactory: (pool: Pool): PostgresIdempotencyStore => new PostgresIdempotencyStore(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresRegistrationRepository,
      useFactory: (pool: Pool): PostgresRegistrationRepository =>
        new PostgresRegistrationRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: Argon2AgentKeyIssuer,
      useFactory: (): Argon2AgentKeyIssuer => {
        const config = loadConfig();
        if (!config.ok) {
          throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
        }
        return new Argon2AgentKeyIssuer({
          pepper: requireAuthPepper(),
          keyPrefix: config.env.AUTH_AGENT_KEY_PREFIX,
          defaultTtlSeconds: config.env.AUTH_AGENT_KEY_TTL_SEC,
        });
      },
    },
    {
      provide: HttpHealthProber,
      useFactory: (): HttpHealthProber => new HttpHealthProber(),
    },
    {
      provide: PostgresVersionLifecycleRepository,
      useFactory: (pool: Pool): PostgresVersionLifecycleRepository =>
        new PostgresVersionLifecycleRepository(pool),
      inject: [DATABASE_POOL],
    },
    // ---- 智能体目录 ----
    {
      provide: PostgresAgentCatalogRepository,
      useFactory: (pool: Pool): PostgresAgentCatalogRepository =>
        new PostgresAgentCatalogRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresDeploymentRepository,
      useFactory: (pool: Pool): PostgresDeploymentRepository =>
        new PostgresDeploymentRepository(pool),
      inject: [DATABASE_POOL],
    },

    // ---- 配置（6 层继承的读写）----
    {
      provide: PostgresConfigRepository,
      useFactory: (pool: Pool): PostgresConfigRepository => new PostgresConfigRepository(pool),
      inject: [DATABASE_POOL],
    },

    // ---- 实时事件（发件箱读写）----
    {
      provide: PostgresEventRepository,
      useFactory: (pool: Pool): PostgresEventRepository => new PostgresEventRepository(pool),
      inject: [DATABASE_POOL],
    },

    // ---- 观测态（证据 / 实例 / 项目归属）----
    {
      provide: PostgresHealthEvidenceRepository,
      useFactory: (pool: Pool): PostgresHealthEvidenceRepository =>
        new PostgresHealthEvidenceRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresAgentInstanceRepository,
      useFactory: (pool: Pool): PostgresAgentInstanceRepository =>
        new PostgresAgentInstanceRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresAgentProjectScopeRepository,
      useFactory: (pool: Pool): PostgresAgentProjectScopeRepository =>
        new PostgresAgentProjectScopeRepository(pool),
      inject: [DATABASE_POOL],
    },

    // ---- 出向凭证 ----
    {
      provide: PostgresOutboundCredentialRepository,
      useFactory: (pool: Pool): PostgresOutboundCredentialRepository =>
        new PostgresOutboundCredentialRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: SECRET_CIPHER,
      useFactory: (): SecretCipher => buildSecretCipher(),
    },
    {
      provide: RandomOutboundKeyIssuer,
      useFactory: (): RandomOutboundKeyIssuer => {
        const config = loadConfig();
        if (!config.ok) {
          throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
        }
        return new RandomOutboundKeyIssuer(config.env.AUTH_OUTBOUND_KEY_PREFIX);
      },
    },

    // ---- 入向凭证 ----
    {
      provide: PostgresInboundCredentialRepository,
      useFactory: (pool: Pool): PostgresInboundCredentialRepository =>
        new PostgresInboundCredentialRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresCredentialDirectory,
      useFactory: (pool: Pool): PostgresCredentialDirectory =>
        new PostgresCredentialDirectory(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresAgentHeartbeatSource,
      useFactory: (pool: Pool): PostgresAgentHeartbeatSource =>
        new PostgresAgentHeartbeatSource(pool),
      inject: [DATABASE_POOL],
    },

    // ---- 自举凭证（bootstrap）----
    {
      provide: PostgresBootstrapCredentialRepository,
      useFactory: (pool: Pool): PostgresBootstrapCredentialRepository =>
        new PostgresBootstrapCredentialRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: Argon2BootstrapKeyIssuer,
      useFactory: (): Argon2BootstrapKeyIssuer => {
        const config = loadConfig();
        if (!config.ok) {
          throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
        }
        return new Argon2BootstrapKeyIssuer({
          pepper: requireAuthPepper(),
          keyPrefix: config.env.AUTH_AGENT_KEY_PREFIX,
        });
      },
    },

    // ---- 运行期：出向调用的读模型 ----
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
      provide: PostgresCallRecordRepository,
      useFactory: (pool: Pool): PostgresCallRecordRepository =>
        new PostgresCallRecordRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresCallTraceScopeResolver,
      useFactory: (pool: Pool): PostgresCallTraceScopeResolver =>
        new PostgresCallTraceScopeResolver(pool),
      inject: [DATABASE_POOL],
    },

    // ---- 观测读侧：审计事件查询 ----
    {
      provide: PostgresAuditEventQueryRepository,
      useFactory: (pool: Pool): PostgresAuditEventQueryRepository =>
        new PostgresAuditEventQueryRepository(pool),
      inject: [DATABASE_POOL],
    },

    // ---- 观测读侧：拓扑图 ----
    {
      provide: PostgresTopologyRepository,
      useFactory: (pool: Pool): PostgresTopologyRepository => new PostgresTopologyRepository(pool),
      inject: [DATABASE_POOL],
    },

    // ---- 观测读侧：项目概览 ----
    {
      provide: PostgresProjectOverviewRepository,
      useFactory: (pool: Pool): PostgresProjectOverviewRepository =>
        new PostgresProjectOverviewRepository(pool),
      inject: [DATABASE_POOL],
    },

    // ---- 观测读侧：指标查询后端 ----
    // Prometheus 只做**内部**源：对外一律经 `metric_query` 服务并强制注入
    // `tenant_id` 过滤（C-30 / CF-09 / O-23）。
    {
      provide: PrometheusMetricQuery,
      useFactory: (): PrometheusMetricQuery => {
        const env = loadEnvOrThrow();
        return new PrometheusMetricQuery({
          baseUrl: env.PROMETHEUS_QUERY_URL,
          timeoutMs: env.PROMETHEUS_QUERY_TIMEOUT_MS,
        });
      },
    },

    // ---- 观测读侧：日志查询后端 ----
    // Loki 同样只做**内部**源：对外经 `getAgentLogs` 端点，强制注入租户过滤
    // 并在结果侧再剔一次（O-24 / O-27）。
    {
      provide: LokiLogQuery,
      useFactory: (): LokiLogQuery => {
        const env = loadEnvOrThrow();
        return new LokiLogQuery({
          baseUrl: env.LOKI_URL,
          tenantId: env.LOKI_TENANT_ID,
          timeoutMs: env.LOKI_QUERY_TIMEOUT_MS,
        });
      },
    },
    {
      provide: PostgresAgentCapabilityScopeRepository,
      useFactory: (pool: Pool): PostgresAgentCapabilityScopeRepository =>
        new PostgresAgentCapabilityScopeRepository(pool),
      inject: [DATABASE_POOL],
    },

    // ---- 告警：规则与实例 ----
    {
      provide: PostgresAlertRuleRepository,
      useFactory: (pool: Pool): PostgresAlertRuleRepository =>
        new PostgresAlertRuleRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresAlertTargetResolver,
      useFactory: (pool: Pool): PostgresAlertTargetResolver =>
        new PostgresAlertTargetResolver(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresAlertRepository,
      useFactory: (pool: Pool): PostgresAlertRepository => new PostgresAlertRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresAlertScopeResolver,
      useFactory: (pool: Pool): PostgresAlertScopeResolver => new PostgresAlertScopeResolver(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: HttpOutboundAgentClient,
      useFactory: (): HttpOutboundAgentClient => new HttpOutboundAgentClient(),
    },

    // ---- 运行期：异步任务 ----
    {
      provide: PostgresTaskRepository,
      useFactory: (pool: Pool): PostgresTaskRepository => new PostgresTaskRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresTaskScopeResolver,
      useFactory: (pool: Pool): PostgresTaskScopeResolver => new PostgresTaskScopeResolver(pool),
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

    // ---- 运行期：限流计数（Redis）----
    // 客户端是**惰性**连接的：Redis 不可用时 api 进程照样能启动，
    // 真正的问题是每次限流判定返回 `50002`（fail-closed，RQ-09 / RQ-10）。
    {
      provide: REDIS_COUNTER_CLIENT,
      useFactory: (): RedisCounterClient =>
        new LazyRedisCounterClient(resolveRedisUrl(loadEnvOrThrow())),
    },
    {
      provide: RedisInvocationCounter,
      useFactory: (client: RedisCounterClient): RedisInvocationCounter =>
        new RedisInvocationCounter(client, loadEnvOrThrow().RATE_LIMIT_REDIS_KEY_PREFIX),
      inject: [REDIS_COUNTER_CLIENT],
    },
    {
      provide: PlatformTaskSchedulerLogger,
      useFactory: (): PlatformTaskSchedulerLogger => new PlatformTaskSchedulerLogger(),
    },

    // ---- 项目 / 环境 / 成员 ----
    {
      provide: PostgresProjectRepository,
      useFactory: (pool: Pool): PostgresProjectRepository => new PostgresProjectRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresPlatformSettingsReader,
      useFactory: (pool: Pool): PostgresPlatformSettingsReader =>
        new PostgresPlatformSettingsReader(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresProjectProvisioner,
      useFactory: (pool: Pool): PostgresProjectProvisioner => new PostgresProjectProvisioner(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresEnvironmentRepository,
      useFactory: (pool: Pool): PostgresEnvironmentRepository =>
        new PostgresEnvironmentRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresEnvironmentReferenceCounter,
      useFactory: (pool: Pool): PostgresEnvironmentReferenceCounter =>
        new PostgresEnvironmentReferenceCounter(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresMemberRepository,
      useFactory: (pool: Pool): PostgresMemberRepository => new PostgresMemberRepository(pool),
      inject: [DATABASE_POOL],
    },
  ],
  exports: [
    DATABASE_POOL,
    AUTH_PEPPER,
    SECRET_CIPHER,
    PostgresInboundCredentialStore,
    PostgresAuthorizationRepository,
    PostgresAuditSink,
    AUDIT_SINK,
    PostgresIdempotencyStore,
    PostgresRegistrationRepository,
    Argon2AgentKeyIssuer,
    HttpHealthProber,
    PostgresVersionLifecycleRepository,
    PostgresAgentCatalogRepository,
    PostgresDeploymentRepository,
    PostgresConfigRepository,
    PostgresEventRepository,
    PostgresHealthEvidenceRepository,
    PostgresAgentInstanceRepository,
    PostgresAgentProjectScopeRepository,
    PostgresOutboundCredentialRepository,
    RandomOutboundKeyIssuer,
    PostgresInboundCredentialRepository,
    PostgresCredentialDirectory,
    PostgresAgentHeartbeatSource,
    PostgresBootstrapCredentialRepository,
    Argon2BootstrapKeyIssuer,
    PostgresInvocationTargetRepository,
    PostgresOutboundCredentialResolver,
    PostgresCallRecordRepository,
    PostgresCallTraceScopeResolver,
    PostgresAuditEventQueryRepository,
    PostgresTopologyRepository,
    PostgresProjectOverviewRepository,
    PrometheusMetricQuery,
    LokiLogQuery,
    PostgresAgentCapabilityScopeRepository,
    PostgresAlertRuleRepository,
    PostgresAlertTargetResolver,
    PostgresAlertRepository,
    PostgresAlertScopeResolver,
    HttpOutboundAgentClient,
    PostgresTaskRepository,
    PostgresTaskScopeResolver,
    PostgresTenantDirectoryRepository,
    S3TaskResultStore,
    REDIS_COUNTER_CLIENT,
    RedisInvocationCounter,
    PlatformTaskSchedulerLogger,
    PostgresProjectRepository,
    PostgresPlatformSettingsReader,
    PostgresProjectProvisioner,
    PostgresEnvironmentRepository,
    PostgresEnvironmentReferenceCounter,
    PostgresMemberRepository,
  ],
})
export class InfrastructureModule {}

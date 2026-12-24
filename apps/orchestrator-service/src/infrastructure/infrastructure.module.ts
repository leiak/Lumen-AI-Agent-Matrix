/**
 * 基础设施层模块（仓储实现、外部客户端）。
 *
 * ## 为什么单独一个模块
 *
 * 四层架构里，`infrastructure` 是**唯一**允许碰数据库驱动与外部系统的层
 * （工程规范 ES-12）。编排这一侧要碰的东西比 api 少，但**性质**一样：
 *
 *   - PostgreSQL（三个仓储）；
 *   - 智能体的出向调用（凭证解析 + HTTP 客户端）。
 *
 * ## 装配原则
 *
 * 所有需要**运行时配置**的依赖都在这里用工厂函数构造，
 * 工厂在**模块初始化时**执行一次——配置缺失要在启动时就炸，
 * 而不是等到第一次执行编排时才炸（CF-02：fail fast）。
 *
 * ## 与 `apps/api` 的**刻意重复**
 *
 * 连接池、信封加密器、出向凭证解析器这三样在 api 那边也有一份。
 * 看起来该上提到 `packages/`，但它们的**装配方式**依赖各自 app 的
 * 配置项（`KMS_*`、`DATABASE_*` 的解析路径不一样），
 * 而**行为**本身已经在 `packages/agent-runtime` 里共用了
 * （`LocalEnvelopeCipher` / `VaultTransitEnvelopeCipher` /
 * `PostgresOutboundCredentialResolver` / `HttpOutboundAgentClient`）。
 *
 * 重复的是**装配**，不是**实现**——这正是 ES-04（apps 不互相 import）
 * 逼出来的那一小块代价，比新增一个发布单元划算。
 */

import { Global, Module } from "@nestjs/common";
import type { Pool } from "pg";

import { loadConfig, type BaseEnv } from "@agentvisor/config";
import { createPoolFromEnv } from "@agentvisor/db";
import {
  HttpOutboundAgentClient,
  LocalEnvelopeCipher,
  PostgresOutboundCredentialResolver,
  VaultTransitEnvelopeCipher,
  type SecretCipher,
} from "@agentvisor/agent-runtime";

import {
  createOrchestrationActivities,
  ORCHESTRATION_ACTIVITIES,
} from "../activities/orchestration-activities";
import type { OrchestrationActivities } from "../activities/orchestration-activity-types";
import { AgentNodeService } from "../application/agent-node.service";
import { PostgresOrchestrationCallRecordRepository } from "./postgres-call-record.repository";
import { PostgresOrchestrationExecutionMirrorRepository } from "./postgres-execution-mirror.repository";
import { PostgresOrchestrationTargetRepository } from "./postgres-orchestration-target.repository";

/** 连接池的注入令牌。 */
export const DATABASE_POOL = "AGENTVISOR_ORCHESTRATOR_DATABASE_POOL";

/** 信封加密器的注入令牌（`KMS_PROVIDER` 决定具体实现）。 */
export const SECRET_CIPHER = "AGENTVISOR_ORCHESTRATOR_SECRET_CIPHER";

/**
 * 读取并校验配置（**fail fast**，CF-02）。
 */
function loadEnvOrThrow(): BaseEnv {
  const config = loadConfig();
  if (!config.ok) {
    throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
  }
  return config.env;
}

/**
 * 按 `KMS_PROVIDER` 构造信封加密器。
 *
 * 与 api 那边**同一套**语义：`local` 走主密钥文件（KEK 不出本进程），
 * `vault` 走 Transit（KEK 在 Vault 里，业务明文不出进程）。
 *
 * 编排侧**必须**有它：能力调用要用**出向凭证**，凭证是用信封加密存的，
 * 解不开就调不动智能体。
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

@Global()
@Module({
  providers: [
    {
      provide: DATABASE_POOL,
      useFactory: (): Pool => createPoolFromEnv("agentvisor-orchestrator-service"),
    },
    {
      provide: SECRET_CIPHER,
      useFactory: (): SecretCipher => buildSecretCipher(),
    },
    {
      provide: PostgresOrchestrationTargetRepository,
      useFactory: (pool: Pool): PostgresOrchestrationTargetRepository =>
        new PostgresOrchestrationTargetRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresOrchestrationCallRecordRepository,
      useFactory: (pool: Pool): PostgresOrchestrationCallRecordRepository =>
        new PostgresOrchestrationCallRecordRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresOrchestrationExecutionMirrorRepository,
      useFactory: (pool: Pool): PostgresOrchestrationExecutionMirrorRepository =>
        new PostgresOrchestrationExecutionMirrorRepository(pool),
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
      provide: AgentNodeService,
      useFactory: (
        targets: PostgresOrchestrationTargetRepository,
        credentials: PostgresOutboundCredentialResolver,
        client: HttpOutboundAgentClient,
        callRecords: PostgresOrchestrationCallRecordRepository,
      ): AgentNodeService => new AgentNodeService(targets, credentials, client, callRecords),
      inject: [
        PostgresOrchestrationTargetRepository,
        PostgresOutboundCredentialResolver,
        HttpOutboundAgentClient,
        PostgresOrchestrationCallRecordRepository,
      ],
    },
    {
      provide: ORCHESTRATION_ACTIVITIES,
      useFactory: (
        agentNodes: AgentNodeService,
        mirror: PostgresOrchestrationExecutionMirrorRepository,
        targets: PostgresOrchestrationTargetRepository,
      ): OrchestrationActivities => createOrchestrationActivities({ agentNodes, mirror, targets }),
      inject: [
        AgentNodeService,
        PostgresOrchestrationExecutionMirrorRepository,
        PostgresOrchestrationTargetRepository,
      ],
    },
  ],
  exports: [
    DATABASE_POOL,
    SECRET_CIPHER,
    PostgresOrchestrationTargetRepository,
    PostgresOrchestrationCallRecordRepository,
    PostgresOrchestrationExecutionMirrorRepository,
    PostgresOutboundCredentialResolver,
    HttpOutboundAgentClient,
    AgentNodeService,
    ORCHESTRATION_ACTIVITIES,
  ],
})
export class InfrastructureModule {}

/**
 * 编排模块（接口层）：编排定义 CRUD + DSL 校验 + 提交执行 + 执行态镜像。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的七个编排 operationId；
 *   - `docs/contracts/orchestration.md` §8（API 用法）；
 *   - `docs/security/roles-permissions.md` §8（编排权限点）；
 *   - `docs/contracts/api-index.md` §4（端点矩阵 59 ~ 65）。
 *
 * ## 依赖方向
 *
 * ```text
 * interface/orchestration ──依赖──▶ application/orchestration（端口 + 用例）
 *        │                              │
 *        └──────────────┬───────────────┘
 *                       ▼
 *    infrastructure/orchestration（PostgreSQL 实现 + Temporal 客户端）
 * ```
 *
 * ## 为什么 Temporal 客户端住在 `infrastructure`
 *
 * `@temporalio/client` 是**外部系统客户端**——按工程规范 ES-12，它只能出现在
 * `infrastructure` 层。应用层看到的是 `OrchestrationEngine` 端口，
 * 端口契约里已经写死了失败语义（`50008` / 503）。
 *
 * ## 装配纪律
 *
 *   ① **仓储 / 解析器 / 引擎来自 `InfrastructureModule`**——接口层只认端口；
 *   ② **共享装配**（`AuthGuard` / `PermissionGuard`）来自 `AgentsModule`；
 *   ③ **引擎是单例**——Temporal 连接很贵，一个进程一条连接。
 */

import { Module } from "@nestjs/common";
import type { Pool } from "pg";

import { loadConfig, type BaseEnv } from "@agentvisor/config";

import {
  CreateOrchestrationUseCase,
  GetOrchestrationUseCase,
  ListOrchestrationsUseCase,
  UpdateOrchestrationUseCase,
} from "../../application/orchestration/orchestration.usecase";
import {
  ListOrchestrationExecutionsUseCase,
  RunOrchestrationUseCase,
  ValidateOrchestrationUseCase,
} from "../../application/orchestration/orchestration-run.usecase";
import { InfrastructureModule, DATABASE_POOL } from "../../infrastructure/infrastructure.module";
import { PostgresAuditSink } from "../../infrastructure/audit/postgres-audit-sink";
import { PostgresCapabilityResolver } from "../../infrastructure/orchestration/postgres-capability-resolver";
import { PostgresOrchestrationRepository } from "../../infrastructure/orchestration/postgres-orchestration.repository";
import {
  TemporalOrchestrationEngine,
  buildTemporalOrchestrationEngine,
} from "../../infrastructure/orchestration/temporal-orchestration-engine";
import { PostgresIdempotencyStore } from "../../infrastructure/registration/postgres-idempotency.store";
import { AgentsModule } from "../agents/agents.module";
import { OrchestrationController } from "./orchestration.controller";

/**
 * 读取并校验配置（fail fast，CF-02）。
 *
 * Temporal 的配置缺失**不该**让 api 进程起不来——引擎不可用只影响"提交执行"
 * 这一个动作，读编排定义必须照常可用（`test-strategy.md` §编排：
 * "Temporal 不可用 → `50008`，且**只读**编排定义接口仍可用"）。
 *
 * 所以这里**不**在模块初始化时校验 Temporal 配置，而是在引擎首次使用时
 * 读取；配置非法时同样表现为 `50008`（引擎不可用），而不是把整个 api 拉黑。
 */
function loadEnvOrThrow(): BaseEnv {
  const config = loadConfig();
  if (!config.ok) {
    throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
  }
  return config.env;
}

@Module({
  imports: [InfrastructureModule, AgentsModule],
  controllers: [OrchestrationController],
  providers: [
    // ---- 基础设施实现 ----
    {
      provide: PostgresOrchestrationRepository,
      useFactory: (pool: Pool): PostgresOrchestrationRepository =>
        new PostgresOrchestrationRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresCapabilityResolver,
      useFactory: (pool: Pool): PostgresCapabilityResolver => new PostgresCapabilityResolver(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: TemporalOrchestrationEngine,
      useFactory: (): TemporalOrchestrationEngine =>
        buildTemporalOrchestrationEngine(loadEnvOrThrow()),
      inject: [],
    },

    // ---- 用例 ----
    {
      provide: ListOrchestrationsUseCase,
      useFactory: (repo: PostgresOrchestrationRepository): ListOrchestrationsUseCase =>
        new ListOrchestrationsUseCase(repo),
      inject: [PostgresOrchestrationRepository],
    },
    {
      provide: GetOrchestrationUseCase,
      useFactory: (repo: PostgresOrchestrationRepository): GetOrchestrationUseCase =>
        new GetOrchestrationUseCase(repo),
      inject: [PostgresOrchestrationRepository],
    },
    {
      provide: CreateOrchestrationUseCase,
      useFactory: (
        repo: PostgresOrchestrationRepository,
        capabilities: PostgresCapabilityResolver,
        audit: PostgresAuditSink,
      ): CreateOrchestrationUseCase => new CreateOrchestrationUseCase(repo, capabilities, audit),
      inject: [PostgresOrchestrationRepository, PostgresCapabilityResolver, PostgresAuditSink],
    },
    {
      provide: UpdateOrchestrationUseCase,
      useFactory: (
        repo: PostgresOrchestrationRepository,
        audit: PostgresAuditSink,
      ): UpdateOrchestrationUseCase => new UpdateOrchestrationUseCase(repo, audit),
      inject: [PostgresOrchestrationRepository, PostgresAuditSink],
    },
    {
      provide: ValidateOrchestrationUseCase,
      useFactory: (
        repo: PostgresOrchestrationRepository,
        capabilities: PostgresCapabilityResolver,
        audit: PostgresAuditSink,
      ): ValidateOrchestrationUseCase =>
        new ValidateOrchestrationUseCase(repo, capabilities, audit),
      inject: [PostgresOrchestrationRepository, PostgresCapabilityResolver, PostgresAuditSink],
    },
    {
      provide: RunOrchestrationUseCase,
      useFactory: (
        repo: PostgresOrchestrationRepository,
        capabilities: PostgresCapabilityResolver,
        engine: TemporalOrchestrationEngine,
        idempotency: PostgresIdempotencyStore,
        audit: PostgresAuditSink,
      ): RunOrchestrationUseCase =>
        new RunOrchestrationUseCase(repo, capabilities, engine, idempotency, audit),
      inject: [
        PostgresOrchestrationRepository,
        PostgresCapabilityResolver,
        TemporalOrchestrationEngine,
        PostgresIdempotencyStore,
        PostgresAuditSink,
      ],
    },
    {
      provide: ListOrchestrationExecutionsUseCase,
      useFactory: (repo: PostgresOrchestrationRepository): ListOrchestrationExecutionsUseCase =>
        new ListOrchestrationExecutionsUseCase(repo),
      inject: [PostgresOrchestrationRepository],
    },
  ],
  exports: [
    PostgresOrchestrationRepository,
    PostgresCapabilityResolver,
    TemporalOrchestrationEngine,
  ],
})
export class OrchestrationModule {}

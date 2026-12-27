/**
 * 观测读侧模块（接口层）：调用流水、调用链详情、审计事件。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `listCalls` / `getCallTrace` / `listAuditEvents`；
 *   - `docs/contracts/api-index.md` §8 矩阵第 44 / 45 / 54 行；
 *   - `docs/security/roles-permissions.md` §5.1 Step 4（数据范围过滤）、§8（权限点）；
 *   - `docs/platform/console-views.md` §6（调用流水页）。
 *
 * ## 四个端点
 *
 * | operationId    | 路径                                        | 权限点            | 路径类别 |
 * | -------------- | ------------------------------------------- | ----------------- | -------- |
 * | `listCalls`    | `GET /v1/projects/{project_id}/calls`       | `call:read`       | B 类     |
 * | `getCallTrace` | `GET /v1/calls/{trace_id}`                  | `call:trace_read` | C 类     |
 * | `listAuditEvents` | `GET /v1/projects/{project_id}/audit-events` | `audit:read`    | B 类     |
 * | `getAgentLogs` | `GET /v1/projects/{project_id}/agents/{agent_id}/logs` | `agent:log_read` | B 类 |
 *
 * B 类路径自带 `project_id`；C 类路径没有，服务端**反查**归属项目
 * （`@ResolveProjectScope("call_trace")`）——反查发生在鉴权**之前**，
 * 否则就变成"先放行、再发现越权"。
 *
 * ## 依赖方向
 *
 * ```text
 * interface/observability ──依赖──▶ application/observability（端口 + 用例）
 *        │                              │
 *        └──────────────┬───────────────┘
 *                       ▼
 *        infrastructure/observability + infrastructure/runtime（实现）
 * ```
 *
 * ## 三条装配纪律
 *
 *   ① **共享装配**——`PRINCIPAL_RESOLVER` / `AuthGuard` / `PermissionGuard` /
 *      `AuthorizationService` 来自 `AgentsModule`；`ProjectScopeResolverRegistry`
 *      来自全局的 `ProjectScopeModule`。同一个请求在不同端点上必须被解析成
 *      同一个主体、反查到同一个项目；
 *   ② **仓储实现来自 `InfrastructureModule`**——接口层只认端口，
 *      具体 SQL 在 `infrastructure` 里；
 *   ③ **C 类反查器在 `onModuleInit` 注册**——早于任何请求，又不早于依赖装配。
 */

import { Module } from "@nestjs/common";
import { loadConfig, resolveLogRedactFields } from "@agentvisor/config";

import { ListAuditEventsUseCase } from "../../application/observability/audit-query.usecase";
import {
  GetCallTraceUseCase,
  ListCallsUseCase,
} from "../../application/observability/call-query.usecase";
import { GetAgentLogsUseCase } from "../../application/observability/log-query.usecase";
import { GetProjectOverviewUseCase } from "../../application/observability/project-overview.usecase";
import { GetTopologyUseCase } from "../../application/observability/topology.usecase";
import { InfrastructureModule } from "../../infrastructure/infrastructure.module";
import { PostgresAuditEventQueryRepository } from "../../infrastructure/observability/postgres-audit-event.repository";
import { PostgresAgentCapabilityScopeRepository } from "../../infrastructure/observability/postgres-agent-capability-scope.repository";
import { PostgresProjectOverviewRepository } from "../../infrastructure/observability/postgres-project-overview.repository";
import { PostgresTopologyRepository } from "../../infrastructure/observability/postgres-topology.repository";
import { LokiLogQuery } from "../../infrastructure/observability/loki-log-query";
import { PostgresAgentProjectScopeRepository } from "../../infrastructure/health/postgres-agent-project-scope.repository";
import {
  PostgresCallRecordRepository,
  PostgresCallTraceScopeResolver,
} from "@agentvisor/agent-runtime/infrastructure";
import { AgentsModule } from "../agents/agents.module";
import { ProjectScopeModule } from "../http/project-scope.module";
import { ProjectScopeResolverRegistry } from "../http/project-scope";
import { AuditQueryController } from "./audit-query.controller";
import { CallQueryController, CallTraceController } from "./call-query.controller";
import { CallTraceProjectScopeResolver } from "./call-trace-project-scope";
import { CallTraceScopeRegistration } from "./call-trace-scope-registration";
import { AgentLogController } from "./log-query.controller";
import { ProjectOverviewController } from "./project-overview.controller";
import { TopologyController } from "./topology.controller";

@Module({
  // `ProjectScopeModule` 是 `@Global()`：反查注册表全进程一个实例。
  // `AgentsModule` 提供共享的认证 / 授权装配。
  imports: [InfrastructureModule, AgentsModule, ProjectScopeModule],
  controllers: [
    CallQueryController,
    CallTraceController,
    AuditQueryController,
    AgentLogController,
    TopologyController,
    ProjectOverviewController,
  ],
  providers: [
    // ---- 调用流水 ----
    {
      provide: ListCallsUseCase,
      useFactory: (calls: PostgresCallRecordRepository): ListCallsUseCase =>
        new ListCallsUseCase(calls),
      inject: [PostgresCallRecordRepository],
    },

    // ---- 调用链详情 ----
    {
      provide: GetCallTraceUseCase,
      useFactory: (
        calls: PostgresCallRecordRepository,
        scopes: PostgresCallTraceScopeResolver,
      ): GetCallTraceUseCase => new GetCallTraceUseCase(calls, scopes),
      inject: [PostgresCallRecordRepository, PostgresCallTraceScopeResolver],
    },

    // ---- 审计事件 ----
    {
      provide: ListAuditEventsUseCase,
      useFactory: (events: PostgresAuditEventQueryRepository): ListAuditEventsUseCase =>
        new ListAuditEventsUseCase(events),
      inject: [PostgresAuditEventQueryRepository],
    },

    // ---- 拓扑图 ----
    {
      provide: GetTopologyUseCase,
      useFactory: (topology: PostgresTopologyRepository): GetTopologyUseCase =>
        new GetTopologyUseCase(topology),
      inject: [PostgresTopologyRepository],
    },

    // ---- 项目概览 ----
    {
      provide: GetProjectOverviewUseCase,
      useFactory: (overview: PostgresProjectOverviewRepository): GetProjectOverviewUseCase =>
        new GetProjectOverviewUseCase(overview),
      inject: [PostgresProjectOverviewRepository],
    },

    // ---- 智能体日志 ----
    // 限幅值与脱敏名单**来自配置**，不写死在代码里（O-26 / O-29）：
    // 限幅是运维策略，脱敏名单是安全策略（DM-10：名单只增不减）。
    {
      provide: GetAgentLogsUseCase,
      useFactory: (
        query: LokiLogQuery,
        scope: PostgresAgentProjectScopeRepository,
        capabilities: PostgresAgentCapabilityScopeRepository,
      ): GetAgentLogsUseCase => {
        const config = loadConfig();
        if (!config.ok) {
          throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
        }
        return new GetAgentLogsUseCase(query, scope, capabilities, {
          maxRangeSec: config.env.LOKI_QUERY_MAX_RANGE_SEC,
          maxLimit: config.env.LOKI_QUERY_MAX_LIMIT,
          redactFields: resolveLogRedactFields(config.env),
        });
      },
      inject: [
        LokiLogQuery,
        PostgresAgentProjectScopeRepository,
        PostgresAgentCapabilityScopeRepository,
      ],
    },

    // ---- C 类路径的归属反查（AI-02）----
    {
      provide: CallTraceProjectScopeResolver,
      useFactory: (scopes: PostgresCallTraceScopeResolver): CallTraceProjectScopeResolver =>
        new CallTraceProjectScopeResolver(scopes),
      inject: [PostgresCallTraceScopeResolver],
    },
    {
      provide: CallTraceScopeRegistration,
      useFactory: (
        registry: ProjectScopeResolverRegistry,
        resolver: CallTraceProjectScopeResolver,
      ): CallTraceScopeRegistration => new CallTraceScopeRegistration(registry, resolver),
      inject: [ProjectScopeResolverRegistry, CallTraceProjectScopeResolver],
    },
  ],
})
export class ObservabilityModule {}

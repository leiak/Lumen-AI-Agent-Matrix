/**
 * 观测态模块（接口层）。
 *
 * 装配切片 D 的四个端点所需的全部依赖：
 *
 * | 端点                                    | 用例                        | 权限点          |
 * | --------------------------------------- | --------------------------- | --------------- |
 * | `POST /v1/agents/{agent_id}/heartbeat`  | `RecordHeartbeatUseCase`    | —（agent 主体） |
 * | `POST /v1/agents/{agent_id}/status`     | `RecordStatusReportUseCase` | —（agent 主体） |
 * | `POST .../agents/{agent_id}/offline`    | `ManualOfflineUseCase`      | `agent:offline` |
 * | `POST .../agents/{agent_id}/online`     | `ManualOnlineUseCase`       | `agent:online`  |
 *
 * ## 认证原语是**共享**装配
 *
 * `PRINCIPAL_RESOLVER` / `AuthGuard` / `PermissionGuard` / `AuthorizationService`
 * 从 `AgentsModule` 导入——同一个请求在不同端点上必须被解析成同一个主体，
 * 出现两套解析器就意味着"同一个 key 在 A 端点是 agent、在 B 端点是别的"。
 */

import { Module } from "@nestjs/common";
import {
  PostgresAgentInstanceRepository,
  PostgresHealthEvidenceRepository,
} from "@agentvisor/health/infrastructure";

import { AssertAgentInProjectUseCase } from "../../application/health/assert-agent-in-project.usecase";
import { RecordHeartbeatUseCase } from "../../application/health/heartbeat.usecase";
import {
  ManualOfflineUseCase,
  ManualOnlineUseCase,
} from "../../application/health/manual-offline.usecase";
import { RecordStatusReportUseCase } from "../../application/health/status-report.usecase";
import { PostgresAgentProjectScopeRepository } from "../../infrastructure/health/postgres-agent-project-scope.repository";
import { PostgresAuditSink } from "../../infrastructure/audit/postgres-audit-sink";
import { AgentsModule } from "../agents/agents.module";
import { AgentObservationController } from "./agent-observation.controller";
import { AgentVisibilityController } from "./agent-visibility.controller";

@Module({
  imports: [AgentsModule],
  controllers: [AgentObservationController, AgentVisibilityController],
  providers: [
    // ---- 证据路径（只写证据，不改观测态）----
    {
      provide: RecordHeartbeatUseCase,
      useFactory: (
        instances: PostgresAgentInstanceRepository,
        evidence: PostgresHealthEvidenceRepository,
      ): RecordHeartbeatUseCase => new RecordHeartbeatUseCase(instances, evidence),
      inject: [PostgresAgentInstanceRepository, PostgresHealthEvidenceRepository],
    },
    {
      provide: RecordStatusReportUseCase,
      useFactory: (
        instances: PostgresAgentInstanceRepository,
        evidence: PostgresHealthEvidenceRepository,
      ): RecordStatusReportUseCase => new RecordStatusReportUseCase(instances, evidence),
      inject: [PostgresAgentInstanceRepository, PostgresHealthEvidenceRepository],
    },

    // ---- 人工下线 / 重新上线（状态位，不是证据行）----
    {
      provide: ManualOfflineUseCase,
      useFactory: (
        instances: PostgresAgentInstanceRepository,
        audit: PostgresAuditSink,
      ): ManualOfflineUseCase => new ManualOfflineUseCase(instances, audit),
      inject: [PostgresAgentInstanceRepository, PostgresAuditSink],
    },
    {
      provide: ManualOnlineUseCase,
      useFactory: (
        instances: PostgresAgentInstanceRepository,
        audit: PostgresAuditSink,
      ): ManualOnlineUseCase => new ManualOnlineUseCase(instances, audit),
      inject: [PostgresAgentInstanceRepository, PostgresAuditSink],
    },
    {
      provide: AssertAgentInProjectUseCase,
      useFactory: (scope: PostgresAgentProjectScopeRepository): AssertAgentInProjectUseCase =>
        new AssertAgentInProjectUseCase(scope),
      inject: [PostgresAgentProjectScopeRepository],
    },
  ],
})
export class ObservationModule {}

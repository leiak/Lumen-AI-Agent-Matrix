/**
 * 告警模块（接口层）：规则 CRUD + 告警实例列表 + 确认告警。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `listAlertRules` / `createAlertRule` /
 *     `updateAlertRule` / `deleteAlertRule` / `listAlerts` / `ackAlert`；
 *   - `docs/contracts/api-index.md` §8 矩阵（告警相关行）、AI-02（C 类路径反查）；
 *   - `docs/platform/alert-rules.md` §9（API 与权限）。
 *
 * ## 六个端点
 *
 * | operationId       | 路径                                                     | 权限点              | 路径类别 |
 * | ----------------- | -------------------------------------------------------- | ------------------- | -------- |
 * | `listAlertRules`  | `GET    /v1/projects/{project_id}/alert-rules`            | `alert_rule:read`   | B 类     |
 * | `createAlertRule` | `POST   /v1/projects/{project_id}/alert-rules`            | `alert_rule:write`  | B 类     |
 * | `updateAlertRule` | `PATCH  /v1/projects/{project_id}/alert-rules/{rule_id}`  | `alert_rule:write`  | B 类     |
 * | `deleteAlertRule` | `DELETE /v1/projects/{project_id}/alert-rules/{rule_id}`  | `alert_rule:delete` | B 类     |
 * | `listAlerts`      | `GET    /v1/projects/{project_id}/alerts`                 | `alert:read`        | B 类     |
 * | `ackAlert`        | `POST   /v1/alerts/{alert_id}/ack`                        | `alert:ack`         | C 类     |
 *
 * ## 依赖方向
 *
 * ```text
 * interface/alerting ──依赖──▶ application/alerting（端口 + 用例）
 *        │                          │
 *        └──────────────┬───────────┘
 *                       ▼
 *        infrastructure/alerting（实现）
 * ```
 *
 * ## 三条装配纪律
 *
 *   ① **共享装配**——`AuthGuard` / `PermissionGuard` / `AuthorizationService`
 *      来自 `AgentsModule`；`ProjectScopeResolverRegistry` 来自全局的
 *      `ProjectScopeModule`。同一个请求在不同端点上必须被解析成同一个主体、
 *      反查到同一个项目；
 *   ② **仓储实现来自 `InfrastructureModule`**——接口层只认端口，
 *      具体 SQL 在 `infrastructure` 里；
 *   ③ **C 类反查器在 `onModuleInit` 注册**——早于任何请求，又不早于依赖装配。
 */

import { Module } from "@nestjs/common";

import {
  CreateAlertRuleUseCase,
  DeleteAlertRuleUseCase,
  ListAlertRulesUseCase,
  UpdateAlertRuleUseCase,
} from "../../application/alerting/alert-rule.usecase";
import { AckAlertUseCase, ListAlertsUseCase } from "../../application/alerting/alert.usecase";
import { InfrastructureModule } from "../../infrastructure/infrastructure.module";
import { PostgresAuditSink } from "../../infrastructure/audit/postgres-audit-sink";
import {
  PostgresAlertRepository,
  PostgresAlertScopeResolver,
} from "../../infrastructure/alerting/postgres-alert.repository";
import {
  PostgresAlertRuleRepository,
  PostgresAlertTargetResolver,
} from "../../infrastructure/alerting/postgres-alert-rule.repository";
import { AgentsModule } from "../agents/agents.module";
import { ProjectScopeModule } from "../http/project-scope.module";
import { ProjectScopeResolverRegistry } from "../http/project-scope";
import { AlertAckController, AlertListController } from "./alert.controller";
import { AlertProjectScopeResolver } from "./alert-project-scope";
import { AlertRuleController } from "./alert-rule.controller";
import { AlertScopeRegistration } from "./alert-scope-registration";

@Module({
  // `ProjectScopeModule` 是 `@Global()`：反查注册表全进程一个实例。
  // `AgentsModule` 提供共享的认证 / 授权装配。
  imports: [InfrastructureModule, AgentsModule, ProjectScopeModule],
  controllers: [AlertRuleController, AlertListController, AlertAckController],
  providers: [
    // ---- 规则 ----
    {
      provide: ListAlertRulesUseCase,
      useFactory: (rules: PostgresAlertRuleRepository): ListAlertRulesUseCase =>
        new ListAlertRulesUseCase(rules),
      inject: [PostgresAlertRuleRepository],
    },
    {
      provide: CreateAlertRuleUseCase,
      useFactory: (
        rules: PostgresAlertRuleRepository,
        targets: PostgresAlertTargetResolver,
        audit: PostgresAuditSink,
      ): CreateAlertRuleUseCase => new CreateAlertRuleUseCase(rules, targets, audit),
      inject: [PostgresAlertRuleRepository, PostgresAlertTargetResolver, PostgresAuditSink],
    },
    {
      provide: UpdateAlertRuleUseCase,
      useFactory: (
        rules: PostgresAlertRuleRepository,
        targets: PostgresAlertTargetResolver,
        audit: PostgresAuditSink,
      ): UpdateAlertRuleUseCase => new UpdateAlertRuleUseCase(rules, targets, audit),
      inject: [PostgresAlertRuleRepository, PostgresAlertTargetResolver, PostgresAuditSink],
    },
    {
      provide: DeleteAlertRuleUseCase,
      useFactory: (
        rules: PostgresAlertRuleRepository,
        audit: PostgresAuditSink,
      ): DeleteAlertRuleUseCase => new DeleteAlertRuleUseCase(rules, audit),
      inject: [PostgresAlertRuleRepository, PostgresAuditSink],
    },

    // ---- 告警实例 ----
    {
      provide: ListAlertsUseCase,
      useFactory: (alerts: PostgresAlertRepository): ListAlertsUseCase =>
        new ListAlertsUseCase(alerts),
      inject: [PostgresAlertRepository],
    },
    {
      provide: AckAlertUseCase,
      useFactory: (
        alerts: PostgresAlertRepository,
        rules: PostgresAlertRuleRepository,
        audit: PostgresAuditSink,
      ): AckAlertUseCase => new AckAlertUseCase(alerts, rules, audit),
      inject: [PostgresAlertRepository, PostgresAlertRuleRepository, PostgresAuditSink],
    },

    // ---- C 类路径的归属反查（AI-02）----
    {
      provide: AlertProjectScopeResolver,
      useFactory: (scopes: PostgresAlertScopeResolver): AlertProjectScopeResolver =>
        new AlertProjectScopeResolver(scopes),
      inject: [PostgresAlertScopeResolver],
    },
    {
      provide: AlertScopeRegistration,
      useFactory: (
        registry: ProjectScopeResolverRegistry,
        resolver: AlertProjectScopeResolver,
      ): AlertScopeRegistration => new AlertScopeRegistration(registry, resolver),
      inject: [ProjectScopeResolverRegistry, AlertProjectScopeResolver],
    },
  ],
})
export class AlertingModule {}

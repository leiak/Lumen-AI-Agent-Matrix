import { Module } from "@nestjs/common";
import { HealthController, ReadinessController } from "./interface/health/health.controller";
import { ObservationModule } from "./interface/health/observation.module";
import { AgentsModule } from "./interface/agents/agents.module";
import { CredentialsModule } from "./interface/credentials/credentials.module";
import { ProjectScopeModule } from "./interface/http/project-scope.module";
import { RuntimeModule } from "./interface/runtime/runtime.module";
import { ObservabilityModule } from "./interface/observability/observability.module";
import { MetricQueryModule } from "./metric-query/metric-query.module";
import { AlertingModule } from "./interface/alerting/alerting.module";
import { ConfigModule } from "./interface/config/config.module";
import { EventsModule } from "./interface/events/events.module";
import { OrchestrationModule } from "./interface/orchestration/orchestration.module";
import { ProjectsModule } from "./interface/projects/projects.module";

/**
 * `agentvisor-api` 的根模块。
 *
 * 分层约束（工程规范 §2）：
 *   interface       —— 路由、DTO、鉴权 Guard、响应包装
 *   application     —— 用例编排、事务边界、幂等
 *   domain          —— 实体、值对象、状态机、策略（**纯 TypeScript**）
 *   infrastructure  —— 仓储实现、外部客户端
 *
 * 模块划分与分层**一一对应**：`AgentsModule` / `CredentialsModule` /
 * `RuntimeModule` 只做装配，业务规则在 `application` / `domain` 里，
 * SQL 在 `infrastructure` 里。
 *
 * ## `ProjectScopeModule` 为什么在这里也 import 一次
 *
 * 它是 `@Global()` 的：全进程只有一个反查注册表，`AuthGuard`（读）与
 * `RuntimeModule`（写 `task` 反查器）必须拿到**同一个**实例。
 * 显式 import 一次是让这件事在根模块上看得见——它不是"顺带"生效的。
 */
@Module({
  imports: [
    MetricQueryModule,
    AgentsModule,
    CredentialsModule,
    ObservationModule,
    RuntimeModule,
    ObservabilityModule,
    AlertingModule,
    ConfigModule,
    EventsModule,
    OrchestrationModule,
    ProjectsModule,
    ProjectScopeModule,
  ],
  controllers: [HealthController, ReadinessController],
  providers: [],
})
export class AppModule {}

/**
 * 指标查询模块（`metric_query`）。
 *
 * **它不是独立进程**：与 api 共用认证与租户上下文，
 * Prometheus 查询是同步 IO，同生命周期便于与项目级 QPS 限流对齐
 * （部署拓扑 §1 / C-30）。拆分条件：Prometheus 查询 p99 连续 10 分钟
 * 超过 api 的 25 ms 预算。
 *
 * ## 依赖方向
 *
 * ```text
 * metric-query（接口层）──依赖──▶ application/observability（端口 + 用例）
 *        │                              │
 *        └──────────────┬───────────────┘
 *                       ▼
 *        infrastructure/observability（Prometheus 客户端）
 * ```
 *
 * 装配纪律与其它模块一致：
 *   - 控制器只依赖**用例**（`GetAgentMetricsUseCase`），不认 Prometheus；
 *   - 端口实现（`PrometheusMetricQuery`）与项目归属校验
 *     （`PostgresAgentProjectScopeRepository`）来自 `InfrastructureModule`；
 *   - **限幅值来自配置**（`PROMETHEUS_QUERY_MAX_RANGE_SEC`），
 *     不写死在代码里——限幅是运维策略，不是业务常量。
 */

import { Module } from "@nestjs/common";
import { loadConfig } from "@agentvisor/config";

import { GetAgentMetricsUseCase } from "../application/observability/metric-query.usecase";
import { InfrastructureModule } from "../infrastructure/infrastructure.module";
import { PostgresAgentProjectScopeRepository } from "../infrastructure/health/postgres-agent-project-scope.repository";
import { PrometheusMetricQuery } from "../infrastructure/observability/prometheus-metric-query";
import { AgentsModule } from "../interface/agents/agents.module";
import { ProjectScopeModule } from "../interface/http/project-scope.module";
import { AgentMetricController } from "./metric-query.controller";

@Module({
  // `AgentsModule` 提供**共享**的认证 / 授权装配（`AuthGuard` / `PermissionGuard` /
  // `AuthorizationService` / `PRINCIPAL_RESOLVER`）——同一个请求在不同端点上
  // 必须被解析成同一个主体，不能出现两套 PrincipalResolver。
  // `ProjectScopeModule` 是 `@Global()` 的：全进程只有一个反查注册表。
  imports: [InfrastructureModule, AgentsModule, ProjectScopeModule],
  controllers: [AgentMetricController],
  providers: [
    {
      provide: GetAgentMetricsUseCase,
      useFactory: (
        query: PrometheusMetricQuery,
        scope: PostgresAgentProjectScopeRepository,
      ): GetAgentMetricsUseCase => {
        const config = loadConfig();
        if (!config.ok) {
          throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
        }
        return new GetAgentMetricsUseCase(query, scope, config.env.PROMETHEUS_QUERY_MAX_RANGE_SEC);
      },
      inject: [PrometheusMetricQuery, PostgresAgentProjectScopeRepository],
    },
  ],
})
export class MetricQueryModule {}

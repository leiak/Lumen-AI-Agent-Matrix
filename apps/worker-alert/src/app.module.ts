import { Module } from "@nestjs/common";
import type { Pool } from "pg";
import { createPoolFromEnv } from "@agentvisor/db";
import { loadConfig } from "@agentvisor/config";
import { createLogger } from "@agentvisor/logger";
import { PrometheusMetricQuery } from "@agentvisor/metrics";
import { EvaluateAlertRulesUseCase, RunAlertCycleUseCase } from "@agentvisor/alert/application";

import { AlertEvaluatorScheduler } from "./alert-evaluator.scheduler";
import { PostgresAlertTargetResolver } from "./alert-target.resolver";
import { PostgresAlertTenantDirectory } from "./alert-tenant.directory";
import { DatabasePoolLifecycle } from "./database-pool.lifecycle";
import { PostgresAlertEvaluationStore } from "./alert-evaluation.store";
import { createAlertChannels } from "./notification-channels";
import type { SchedulerLogger } from "./periodic-scheduler";

/**
 * `worker-alert` 的根模块。
 *
 * 分层约束（工程规范 §2）：接口层只做路由与鉴权，用例在应用层，
 * 领域规则在 domain 层（纯 TS），外部客户端在 infrastructure 层。
 *
 * ## 这个进程是干什么的
 *
 * 它是**平台唯一的告警评估器**（ADR-0018 决策 6）：每 60 秒跨租户跑一轮
 *
 * ```text
 *   枚举租户 → 逐租户：评估规则 → 去抖 → 状态流转 → 通知
 * ```
 *
 * ## 三条纪律落在哪
 *
 * | 纪律                        | 落点                                            |
 * | --------------------------- | ----------------------------------------------- |
 * | **单写者**（不并发评估）    | 独立进程 + 骨架的"上一轮没跑完就跳过本轮"         |
 * | **查询失败 ≠ 条件不满足**   | `packages/alert` 的用例层（`null` 与抛错分开）    |
 * | **单租户失败隔离**          | `RunAlertCycleUseCase` 的逐租户 try/catch        |
 *
 * 领域逻辑**不在**这个进程里——它在 `@agentvisor/alert` 包里
 * （`apps/` 之间禁止互相依赖，ES-04；两份裁决器等于没有裁决器）。
 * 这个进程只负责**装配**与**按节奏触发**。
 *
 * ## 它不监听 HTTP
 *
 * worker 没有对外接口：`main.ts` 用 `createApplicationContext` 起进程，
 * 生命周期由编排平台 / K8s 管理。
 */

/** 连接池的注入令牌。 */
export const DATABASE_POOL = "AGENTVISOR_DATABASE_POOL";

/** 调度器日志的注入令牌。 */
export const SCHEDULER_LOGGER = "AGENTVISOR_WORKER_ALERT_LOGGER";

@Module({
  imports: [],
  controllers: [],
  providers: [
    // ---- 基础设施 ----
    {
      provide: DATABASE_POOL,
      useFactory: (): Pool => createPoolFromEnv("agentvisor-worker-alert"),
    },
    {
      provide: SCHEDULER_LOGGER,
      useFactory: (): SchedulerLogger => createLogger({ service: "agentvisor-worker-alert" }),
    },

    // ---- 端口实现 ----
    {
      provide: PostgresAlertEvaluationStore,
      useFactory: (pool: Pool): PostgresAlertEvaluationStore =>
        new PostgresAlertEvaluationStore(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresAlertTargetResolver,
      useFactory: (pool: Pool): PostgresAlertTargetResolver =>
        new PostgresAlertTargetResolver(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresAlertTenantDirectory,
      useFactory: (pool: Pool): PostgresAlertTenantDirectory =>
        new PostgresAlertTenantDirectory(pool),
      inject: [DATABASE_POOL],
    },
    {
      // 指标查询：**与对外指标查询同一条代码路径**（ADR-0018 决策 2）。
      // 引擎**不持有** Prometheus 地址——地址由配置注入到端口实现里，
      // 业务代码只认 `MetricQueryPort`。
      provide: PrometheusMetricQuery,
      useFactory: (): PrometheusMetricQuery => {
        const config = loadConfig();
        if (!config.ok) {
          throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
        }
        return new PrometheusMetricQuery({
          baseUrl: config.env.PROMETHEUS_QUERY_URL,
          timeoutMs: config.env.PROMETHEUS_QUERY_TIMEOUT_MS,
        });
      },
    },

    // ---- 用例 ----
    {
      provide: EvaluateAlertRulesUseCase,
      useFactory: (
        store: PostgresAlertEvaluationStore,
        targets: PostgresAlertTargetResolver,
        metrics: PrometheusMetricQuery,
        logger: SchedulerLogger,
      ): EvaluateAlertRulesUseCase => {
        const config = loadConfig();
        if (!config.ok) {
          throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
        }
        return new EvaluateAlertRulesUseCase(
          store,
          targets,
          metrics,
          createAlertChannels({
            logger,
            webhookUrl: config.env.ALERT_WEBHOOK_URL,
          }),
          {
            maxAlternationEntries: config.env.ALERT_ALTERNATION_MAX_ENTRIES,
            maxQueryConcurrency: config.env.ALERT_QUERY_MAX_CONCURRENCY,
            queryTimeoutMs: config.env.ALERT_QUERY_TIMEOUT_MS,
          },
        );
      },
      inject: [
        PostgresAlertEvaluationStore,
        PostgresAlertTargetResolver,
        PrometheusMetricQuery,
        SCHEDULER_LOGGER,
      ],
    },
    {
      provide: RunAlertCycleUseCase,
      useFactory: (
        tenants: PostgresAlertTenantDirectory,
        evaluator: EvaluateAlertRulesUseCase,
      ): RunAlertCycleUseCase => new RunAlertCycleUseCase(tenants, evaluator),
      inject: [PostgresAlertTenantDirectory, EvaluateAlertRulesUseCase],
    },

    // ---- 调度 ----
    {
      provide: AlertEvaluatorScheduler,
      useFactory: (
        cycle: RunAlertCycleUseCase,
        logger: SchedulerLogger,
      ): AlertEvaluatorScheduler => {
        const config = loadConfig();
        if (!config.ok) {
          throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
        }
        return new AlertEvaluatorScheduler(
          cycle,
          logger,
          config.env.ALERT_EVALUATION_INTERVAL_SEC * 1000,
        );
      },
      inject: [RunAlertCycleUseCase, SCHEDULER_LOGGER],
    },
    {
      provide: DatabasePoolLifecycle,
      useFactory: (pool: Pool): DatabasePoolLifecycle => new DatabasePoolLifecycle(pool),
      inject: [DATABASE_POOL],
    },
  ],
})
export class AppModule {}

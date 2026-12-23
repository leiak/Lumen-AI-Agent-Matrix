import { Module } from "@nestjs/common";
import type { Pool } from "pg";
import { createPoolFromEnv } from "@agentvisor/db";
import {
  HealthEvaluatorUseCase,
  RefreshRuntimeStatusUseCase,
  RunHealthCycleUseCase,
  RunProbeCycleUseCase,
} from "@agentvisor/health/application";
import {
  HttpHealthProber,
  PostgresAgentInstanceRepository,
  PostgresDeploymentRuntimeRepository,
  PostgresHealthEvidenceRepository,
  PostgresProbeTargetRepository,
  PostgresTenantDirectoryRepository,
} from "@agentvisor/health/infrastructure";
import { createLogger } from "@agentvisor/logger";

import { DatabasePoolLifecycle } from "./database-pool.lifecycle";
import { HealthEvaluatorScheduler } from "./health-evaluator.scheduler";
import { ProbeScheduler } from "./probe-scheduler";
import type { SchedulerLogger } from "./periodic-scheduler";

/**
 * `worker-health` 的根模块。
 *
 * 分层约束（工程规范 §2）：接口层只做路由与鉴权，用例在应用层，
 * 领域规则在 domain 层（纯 TS），外部客户端在 infrastructure 层。
 *
 * ## 这个进程是干什么的
 *
 * 它是**平台唯一的健康裁决器**（C-08）：每 10 秒跨租户跑一轮
 *
 * ```text
 *   枚举租户 → 逐租户：裁决观测态 → 刷新派生态 runtime_status
 * ```
 *
 * 它同时驱动**第二条**周期任务——**探测**（平台主动打智能体健康端点）：
 * 探测结果落成 `source='probe'` 的证据，同样**不改**观测态（C-08）。
 *
 * 裁决逻辑**不在**这个进程里——它在 `@agentvisor/health` 包里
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
export const SCHEDULER_LOGGER = "AGENTVISOR_WORKER_HEALTH_LOGGER";

@Module({
  imports: [],
  controllers: [],
  providers: [
    // ---- 基础设施 ----
    {
      provide: DATABASE_POOL,
      useFactory: (): Pool => createPoolFromEnv("agentvisor-worker-health"),
    },
    {
      provide: SCHEDULER_LOGGER,
      useFactory: (): SchedulerLogger => createLogger({ service: "agentvisor-worker-health" }),
    },

    // ---- 端口实现（观测态切片）----
    {
      provide: PostgresAgentInstanceRepository,
      useFactory: (pool: Pool): PostgresAgentInstanceRepository =>
        new PostgresAgentInstanceRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresHealthEvidenceRepository,
      useFactory: (pool: Pool): PostgresHealthEvidenceRepository =>
        new PostgresHealthEvidenceRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresDeploymentRuntimeRepository,
      useFactory: (pool: Pool): PostgresDeploymentRuntimeRepository =>
        new PostgresDeploymentRuntimeRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresTenantDirectoryRepository,
      useFactory: (pool: Pool): PostgresTenantDirectoryRepository =>
        new PostgresTenantDirectoryRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: PostgresProbeTargetRepository,
      useFactory: (pool: Pool): PostgresProbeTargetRepository =>
        new PostgresProbeTargetRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      // 探测器：平台 → 智能体方向的出向探测（注册期连通性检查走同一个实现）。
      provide: HttpHealthProber,
      useFactory: (): HttpHealthProber => new HttpHealthProber(),
    },

    // ---- 用例 ----
    {
      provide: HealthEvaluatorUseCase,
      useFactory: (
        instances: PostgresAgentInstanceRepository,
        evidence: PostgresHealthEvidenceRepository,
      ): HealthEvaluatorUseCase => new HealthEvaluatorUseCase(instances, evidence),
      inject: [PostgresAgentInstanceRepository, PostgresHealthEvidenceRepository],
    },
    {
      provide: RefreshRuntimeStatusUseCase,
      useFactory: (deployments: PostgresDeploymentRuntimeRepository): RefreshRuntimeStatusUseCase =>
        new RefreshRuntimeStatusUseCase(deployments),
      inject: [PostgresDeploymentRuntimeRepository],
    },
    {
      provide: RunHealthCycleUseCase,
      useFactory: (
        tenants: PostgresTenantDirectoryRepository,
        evaluator: HealthEvaluatorUseCase,
        runtime: RefreshRuntimeStatusUseCase,
      ): RunHealthCycleUseCase => new RunHealthCycleUseCase(tenants, evaluator, runtime),
      inject: [
        PostgresTenantDirectoryRepository,
        HealthEvaluatorUseCase,
        RefreshRuntimeStatusUseCase,
      ],
    },

    {
      provide: RunProbeCycleUseCase,
      useFactory: (
        tenants: PostgresTenantDirectoryRepository,
        targets: PostgresProbeTargetRepository,
        prober: HttpHealthProber,
        evidence: PostgresHealthEvidenceRepository,
      ): RunProbeCycleUseCase => new RunProbeCycleUseCase(tenants, targets, prober, evidence),
      inject: [
        PostgresTenantDirectoryRepository,
        PostgresProbeTargetRepository,
        HttpHealthProber,
        PostgresHealthEvidenceRepository,
      ],
    },

    // ---- 调度 ----
    {
      provide: HealthEvaluatorScheduler,
      useFactory: (
        cycle: RunHealthCycleUseCase,
        logger: SchedulerLogger,
      ): HealthEvaluatorScheduler => new HealthEvaluatorScheduler(cycle, logger),
      inject: [RunHealthCycleUseCase, SCHEDULER_LOGGER],
    },
    {
      provide: ProbeScheduler,
      useFactory: (cycle: RunProbeCycleUseCase, logger: SchedulerLogger): ProbeScheduler =>
        new ProbeScheduler(cycle, logger),
      inject: [RunProbeCycleUseCase, SCHEDULER_LOGGER],
    },
    {
      provide: DatabasePoolLifecycle,
      useFactory: (pool: Pool): DatabasePoolLifecycle => new DatabasePoolLifecycle(pool),
      inject: [DATABASE_POOL],
    },
  ],
})
export class AppModule {}

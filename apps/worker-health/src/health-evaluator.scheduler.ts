/**
 * 健康裁决调度器（10 秒周期）。
 *
 * **契约依据**：`docs/contracts/health-heartbeat.md` §3（Health Evaluator，10s 周期）、
 * `docs/conflict-ledger.md` 的 **C-08**（单一裁决器）、
 * `docs/engineering/deployment-topology.md` §1（worker-health 的运行形态）。
 *
 * ## 这个进程是**唯一**的裁决器
 *
 * C-08 裁决把"三条健康路径只写证据、单一裁决器写观测态"立成铁律。
 * 这个调度器就是那个裁决器的**触发器**：它不判定任何东西，
 * 只负责**按 10 秒的节奏**把"跑一轮"这件事交给 `RunHealthCycleUseCase`。
 *
 * ## 节奏纪律在骨架里
 *
 * 防重叠 / 失败不中断 / 可停止这三条写在 `PeriodicScheduler` 基类里——
 * 探测调度器共用同一套纪律，两个调度器的行为因此天然一致。
 */

import type { HealthCyclePort } from "@agentvisor/health/application";

import { PeriodicScheduler, type SchedulerLogger } from "./periodic-scheduler";

export type { SchedulerLogger } from "./periodic-scheduler";

/** 裁决周期（毫秒）——心跳契约 §3 规定的 10 秒。 */
export const EVALUATOR_INTERVAL_MS = 10_000;

/** 健康裁决调度器。 */
export class HealthEvaluatorScheduler extends PeriodicScheduler {
  constructor(
    private readonly cycle: HealthCyclePort,
    logger: SchedulerLogger,
  ) {
    super(EVALUATOR_INTERVAL_MS, logger);
  }

  /** 跑一轮裁决。 */
  protected async execute(): Promise<void> {
    const summary = await this.cycle.run();
    this.logger.info(
      {
        tenants: summary.tenants,
        evaluated: summary.evaluated,
        changed: summary.changed,
        deployments: summary.deployments,
        runtime_changed: summary.runtime_changed,
        failed_tenants: summary.failures.length,
      },
      "健康裁决完成",
    );
    for (const failure of summary.failures) {
      this.logger.error({ tenant_id: failure.tenant_id, reason: failure.message }, "租户裁决失败");
    }
  }

  protected failureMessage(): string {
    return "健康裁决轮次失败";
  }
}

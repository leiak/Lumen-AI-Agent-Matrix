/**
 * 探测调度器（周期任务）。
 *
 * **契约依据**：`docs/contracts/health-heartbeat.md` §2.4（`probe` 是平台内部周期任务，
 * **无对外公开接口**）、§6（探测周期 `min(heartbeat_interval_sec, 60)` 秒）、
 * `docs/conflict-ledger.md` 的 **C-08**（探测只写证据，不改观测态）。
 *
 * ## 调度节奏 = 10 秒，而**不是**每个实例的探测周期
 *
 * 契约规定的探测周期是 `min(heartbeat_interval_sec, 60)` 秒（最小 10 秒，最大 60 秒）。
 * 调度器的 tick 取 **10 秒**——即 Manifest 允许的**最小**探测周期：
 *
 *   - tick 太大 → 心跳周期 10 秒的实例探测会迟到，占用它的故障暴露窗口；
 *   - tick 太小 → 白跑（每个 tick 都要查一遍库、判一遍到期）。
 *
 * "该实例探不探"的判断在用例里（`isProbeDue`），
 * 调度器只负责**按节奏问一次**——它是触发器，不是裁判。
 *
 * ## 它只写证据
 *
 * 探测结果落成 `source='probe'` 的证据行，**不改**观测态——
 * 观测态永远由 Health Evaluator 独家写（C-08 / CT-49）。
 */

import type { ProbeCyclePort } from "@agentvisor/health/application";

import { PeriodicScheduler, type SchedulerLogger } from "./periodic-scheduler";

export type { SchedulerLogger } from "./periodic-scheduler";

/** 调度周期（毫秒）——不小于 Manifest 允许的最小探测周期（10 秒）。 */
export const PROBE_CYCLE_INTERVAL_MS = 10_000;

/** 健康探测调度器。 */
export class ProbeScheduler extends PeriodicScheduler {
  constructor(
    private readonly cycle: ProbeCyclePort,
    logger: SchedulerLogger,
  ) {
    super(PROBE_CYCLE_INTERVAL_MS, logger);
  }

  /** 跑一轮探测。 */
  protected async execute(): Promise<void> {
    const summary = await this.cycle.run();
    this.logger.info(
      {
        tenants: summary.tenants,
        due: summary.due,
        probed: summary.probed,
        healthy: summary.healthy,
        failed: summary.failed,
        failed_tenants: summary.failures.length,
      },
      "健康探测完成",
    );
    for (const failure of summary.failures) {
      this.logger.error({ tenant_id: failure.tenant_id, reason: failure.message }, "租户探测失败");
    }
  }

  protected failureMessage(): string {
    return "健康探测轮次失败";
  }
}

/**
 * 告警评估的**周期调度**（60 秒一轮）。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` §6（评估周期 60s）、§12（承载进程是独立进程
 *     `apps/worker-alert`）、R-43（独立进程，单写者语义）、R-45（单租户失败隔离）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 6 第 17 ~ 20 条、决策 7 第 23 条。
 *
 * ## 一轮里发生了什么
 *
 * ```text
 *   枚举租户（跨租户只读）
 *     └─ 逐租户：评估规则 → 去抖 → 状态流转（同事务）→ 通知 → 回写投递结果
 * ```
 *
 * ## 失败在哪一层被吃掉
 *
 * - **枚举失败**（数据库层面）→ 整轮做不了 → **向上抛**，
 *   由 `PeriodicScheduler` 记日志、下一轮照常；
 * - **单租户失败** → 记进 `failures`，**继续下一个租户**（R-45），
 *   该租户本轮**不产生任何状态变更**；
 * - **单条规则失败** → 记进 `failures`，继续下一条规则（R-45 的规则级对应物）。
 *
 * 所以本类**从不**因为某个租户出问题而退出——引擎的"活着"比"这一轮准"重要：
 * 引擎挂掉意味着去抖计数永久停更，而去抖计数停更意味着**告警永远不再触发**。
 */

import type { AlertCycleSummary, RunAlertCycleUseCase } from "@agentvisor/alert/application";

import { PeriodicScheduler, type SchedulerLogger } from "./periodic-scheduler";

/** 告警评估调度器。 */
export class AlertEvaluatorScheduler extends PeriodicScheduler {
  constructor(
    private readonly cycle: RunAlertCycleUseCase,
    logger: SchedulerLogger,
    intervalMs: number,
  ) {
    super(intervalMs, logger);
  }

  /** 跑一轮评估。 */
  protected async execute(): Promise<void> {
    const summary = await this.cycle.run();
    this.logSummary(summary);
  }

  /** 整轮失败时用的日志文案。 */
  protected failureMessage(): string {
    return "告警评估轮次失败";
  }

  /** 把一轮的汇总写进日志；失败条目**逐条**列出（R-45 要求"记明租户与原因"）。 */
  private logSummary(summary: AlertCycleSummary): void {
    const payload = {
      tenants: summary.tenants,
      rules: summary.rules,
      changed: summary.changed,
      skipped: summary.skipped,
      notified: summary.notified,
      failures: summary.failures.length,
    };
    if (summary.failures.length === 0) {
      this.logger.info(payload, "告警评估轮次完成");
      return;
    }
    this.logger.warn(
      { ...payload, details: summary.failures },
      "告警评估轮次完成（部分租户 / 规则失败，已隔离）",
    );
  }
}

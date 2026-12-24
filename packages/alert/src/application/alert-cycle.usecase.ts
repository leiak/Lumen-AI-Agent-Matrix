/**
 * 告警评估**一轮**的编排用例（worker 的 60 秒周期跑一次）。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` §12（R-43 独立进程、R-44 跨租户枚举、
 *     R-45 单租户失败隔离）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 6（60 秒周期、单写者）、决策 7（跨租户只读枚举 + 逐租户独立事务）。
 *
 * ## 与健康裁决的形状**一样**，但语义**不同**
 *
 * ```text
 *   枚举租户 → 逐租户：评估规则 → 去抖 → 状态流转 → 通知
 * ```
 *
 * 形状一样是因为两条链路要遵守**同一条**纪律（跨租户只读枚举 + 逐租户独立事务 +
 * 单租户失败隔离）；语义不同是因为告警的失败后果更重——
 * 健康裁决失败只是观测态**滞后**一轮，告警评估失败会让去抖计数**不推进**。
 *
 * ## 枚举失败 ≠ 单租户失败
 *
 * 枚举租户失败是**数据库层面**的问题，整轮都做不了 → 异常**向上抛**。
 * 单租户失败只影响那一个租户 → 记进 `failures`，继续下一个（R-45）。
 */

import type { AlertEvaluationSummary } from "./alert-evaluation.usecase";
import type { AlertTenantScope } from "./alert-evaluation.port";
import { describeError } from "./concurrency";

/** 租户目录端口（**只读**、跨租户）。 */
export interface AlertTenantDirectory {
  /** 列出平台上的**全部**租户 id。 */
  listTenantIds(): Promise<readonly string[]>;
}

/** 单个租户的评估器端口（`EvaluateAlertRulesUseCase` 满足它）。 */
export interface AlertTenantEvaluatorPort {
  evaluateTenant(ctx: AlertTenantScope, now?: Date): Promise<AlertEvaluationSummary>;
}

/** 一轮告警评估的汇总。 */
export interface AlertCycleSummary {
  /** 本轮覆盖的租户数。 */
  readonly tenants: number;
  /** 本轮参与评估的规则数。 */
  readonly rules: number;
  /** 本轮**实际改写**了状态的规则数。 */
  readonly changed: number;
  /** 本轮**跳过**（无目标）的规则数。 */
  readonly skipped: number;
  /** 本轮发出通知的次数。 */
  readonly notified: number;
  /** 失败的租户 / 规则（其余租户不受影响）。 */
  readonly failures: readonly { readonly scope: string; readonly message: string }[];
}

/** 一轮告警评估的编排器。 */
export class RunAlertCycleUseCase {
  constructor(
    private readonly tenants: AlertTenantDirectory,
    private readonly evaluator: AlertTenantEvaluatorPort,
  ) {}

  /**
   * 跑一轮：跨租户枚举，逐租户评估。
   *
   * @param now 评估时刻（注入时钟，便于测试与回放）；默认取平台当前时间。
   */
  async run(now: Date = new Date()): Promise<AlertCycleSummary> {
    // 枚举租户失败 = 整轮做不了 → 向上抛（不吞）。
    const tenantIds = await this.tenants.listTenantIds();

    let rules = 0;
    let changed = 0;
    let skipped = 0;
    let notified = 0;
    const failures: { scope: string; message: string }[] = [];

    for (const tenantId of tenantIds) {
      try {
        const summary = await this.evaluator.evaluateTenant({ tenant_id: tenantId }, now);
        rules += summary.rules;
        changed += summary.changed;
        skipped += summary.skipped;
        notified += summary.notified;
        for (const failure of summary.failures) {
          failures.push({ scope: `${tenantId}/${failure.rule_id}`, message: failure.message });
        }
      } catch (error) {
        // 一个租户失败不影响其它租户（R-45）。
        failures.push({ scope: tenantId, message: describeError(error) });
      }
    }

    return {
      tenants: tenantIds.length,
      rules,
      changed,
      skipped,
      notified,
      failures,
    };
  }
}

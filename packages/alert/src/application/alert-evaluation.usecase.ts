/**
 * 告警规则的**评估用例**（应用层）。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` §3（R-09 变量注入）、§4（能力语义）、
 *     §6（去抖）、§7（生命周期）、§10（通知）、§12（R-43 ~ R-48）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 2 / 5 / 8 / 9 / 11 / 12。
 *
 * ## 一轮评估的形状
 *
 * ```text
 *   规则 → 解析目标 → 构造表达式（分批）→ 逐批求值
 *        → 去抖判定 → 同事务落库 → （需要时）投递通知
 * ```
 *
 * ## 三条**不可越界**的纪律
 *
 * ① **查询失败 ≠ 条件不满足**（决策 12）：`queryInstant` 抛错时本轮**直接失败**——
 *    不创建实例、不改实例、不加计数。一个"查不到"绝不能被读成"没超标"。
 * ② **查询成功但无结果**（`null`）按 **0** 处理（R-40）：这是**正常业务状态**。
 * ③ **目标集合为空**是"**跳过**"，不是"条件不满足"（决策 5 第 16 条）：
 *    没有对象可看 ≠ 对象都没超标。
 *
 * ①②③ 混在一起就是 ADR-0018 反复强调的那类事故：
 * 一次指标后端抖动 → 全平台 `firing` 实例被误判为 `resolved`。
 */

import type { MetricQueryPort } from "@agentvisor/metrics";

import {
  buildAlertExpr,
  type AlertOperator,
  type AlertTargetType,
} from "../domain/alert-capability";
import {
  evaluateAlertState,
  normalizeMetricValue,
  satisfiesCondition,
  type AlertTransition,
} from "../domain/alert-evaluation";
import { buildAlertExpressions } from "../domain/alert-injection";
import type {
  AlertEvaluationRule,
  AlertEvaluationStore,
  AlertNotificationPayload,
  AlertTargetResolverPort,
  AlertTenantScope,
} from "./alert-evaluation.port";
import { describeError, mapWithConcurrency, withTimeout } from "./concurrency";
import {
  dispatchAlertNotifications,
  type AlertNotificationChannel,
} from "./notification-dispatcher";

/** 评估用的可调参数（全部来自配置，语义在 ADR-0018 决策 5 / 12 里）。 */
export interface AlertEvaluationOptions {
  /** 单个 alternation 的条目上限（`ALERT_ALTERNATION_MAX_ENTRIES`）。 */
  readonly maxAlternationEntries: number;
  /** 指标查询并发上限（`ALERT_QUERY_MAX_CONCURRENCY`）。 */
  readonly maxQueryConcurrency: number;
  /** 单次指标查询超时（毫秒，`ALERT_QUERY_TIMEOUT_MS`）。 */
  readonly queryTimeoutMs: number;
}

/** 单条规则的评估结果。 */
export interface AlertRuleEvaluationResult {
  /** 是否因为"没有目标"而跳过。 */
  readonly skipped: boolean;
  /** 是否产生了状态变更（建实例 / 更新 / 恢复 / 重新触发）。 */
  readonly changed: boolean;
  /** 是否投递了通知。 */
  readonly notified: boolean;
}

/** 一个租户一轮评估的汇总。 */
export interface AlertEvaluationSummary {
  readonly rules: number;
  readonly evaluated: number;
  readonly changed: number;
  readonly skipped: number;
  readonly notified: number;
  /** 失败的规则（**该规则**本轮不产生任何状态变更）。 */
  readonly failures: readonly { readonly rule_id: string; readonly message: string }[];
}

/** 告警规则的评估用例。 */
export class EvaluateAlertRulesUseCase {
  constructor(
    private readonly store: AlertEvaluationStore,
    private readonly targets: AlertTargetResolverPort,
    private readonly metrics: MetricQueryPort,
    private readonly channels: readonly AlertNotificationChannel[],
    private readonly options: AlertEvaluationOptions,
  ) {}

  /**
   * 评估一个租户的全部启用规则。
   *
   * **单条规则失败不影响其它规则**——失败被记进 `failures`，
   * 由 worker 记日志（决策 12 第 40 条：失败的这轮**不产生任何状态变更**）。
   */
  async evaluateTenant(
    ctx: AlertTenantScope,
    now: Date = new Date(),
  ): Promise<AlertEvaluationSummary> {
    const rules = await this.store.listEnabledRules(ctx);
    const failures: { rule_id: string; message: string }[] = [];
    let evaluated = 0;
    let changed = 0;
    let skipped = 0;
    let notified = 0;

    for (const rule of rules) {
      try {
        const result = await this.evaluateRule(ctx, rule, now);
        evaluated += 1;
        if (result.skipped) {
          skipped += 1;
        }
        if (result.changed) {
          changed += 1;
        }
        if (result.notified) {
          notified += 1;
        }
      } catch (error) {
        // 本轮该规则**完全不产生状态变更**（决策 12 第 40 条）。
        failures.push({ rule_id: rule.id, message: describeError(error) });
      }
    }

    return { rules: rules.length, evaluated, changed, skipped, notified, failures };
  }

  /** 评估单条规则。 */
  private async evaluateRule(
    ctx: AlertTenantScope,
    rule: AlertEvaluationRule,
    now: Date,
  ): Promise<AlertRuleEvaluationResult> {
    const binding = await this.targets.resolve(ctx, rule);
    // 求值用的表达式 = 能力模板 + 窗口展开 + 变量注入（决策 4 第 12 条）。
    // **不是**库里那份 `expr`——库里那份是落库时的展开结果（排障用）。
    const template = buildAlertExpr(rule.metric, rule.window_sec);
    const injection = buildAlertExpressions(template, binding, this.options.maxAlternationEntries);

    if (injection.kind === "skip") {
      return { skipped: true, changed: false, notified: false };
    }
    if (injection.kind === "error") {
      throw new Error(injection.reason);
    }

    const values = await this.queryValues(injection.expressions);
    const metricValue = pickReportedValue(values, rule.operator);
    const conditionMet = values.some((value) =>
      satisfiesCondition(value, rule.operator, rule.threshold),
    );

    const instance = await this.store.findActiveInstance(ctx, rule.id);
    const outcome = evaluateAlertState({
      conditionMet,
      strikeCount: rule.strike_count,
      recoveryCount: rule.recovery_count,
      instance:
        instance === undefined
          ? undefined
          : {
              id: instance.id,
              status: instance.status,
              started_at: instance.started_at,
              ack_by: instance.ack_by,
              ack_at: instance.ack_at,
            },
    });

    const countersChanged =
      outcome.nextStrikeCount !== rule.strike_count ||
      outcome.nextRecoveryCount !== rule.recovery_count;
    if (outcome.action === "none" && !countersChanged) {
      return { skipped: false, changed: false, notified: false };
    }

    // 只投递给**这条规则点名要的**渠道（R-32）。规则说"只发 console"，
    // 就不能顺手把 webhook / email / im 也敲一遍——那是通知外溢。
    const targets = outcome.notify
      ? this.channels.filter((channel) => rule.channels.includes(channel.name))
      : [];

    const committed = await this.store.commit(ctx, {
      rule,
      instance_id: instance?.id,
      strike_count: outcome.nextStrikeCount,
      recovery_count: outcome.nextRecoveryCount,
      action: outcome.action,
      metric_value: metricValue,
      message: buildAlertMessage(rule, metricValue, outcome.action),
      transition: outcome.transition,
      resolved_at: outcome.action === "resolve" ? now.toISOString() : undefined,
      notify_channels: targets.map((channel) => channel.name),
    });

    if (outcome.notify && committed !== undefined && outcome.transition !== undefined) {
      await this.notify(ctx, committed.id, rule, metricValue, outcome.transition, targets);
    }

    return {
      skipped: false,
      changed: outcome.action !== "none",
      // "投递了通知" = 真的要投出去过。规则没点名渠道时**没有**投递。
      notified: targets.length > 0,
    };
  }

  /** 逐批求值；**任一批抛错** → 整条规则本轮失败（决策 12）。 */
  private async queryValues(expressions: readonly string[]): Promise<readonly number[]> {
    const outcomes = await mapWithConcurrency(
      expressions,
      this.options.maxQueryConcurrency,
      async (expr: string): Promise<number> => {
        const raw = await withTimeout(
          this.metrics.queryInstant({ expr }),
          this.options.queryTimeoutMs,
          "指标查询超时",
        );
        // 查询**成功**但无结果 → 按 0 处理（R-40）。
        return normalizeMetricValue(raw);
      },
    );

    const rejected = outcomes.find((item) => item.status === "rejected");
    if (rejected !== undefined && rejected.status === "rejected") {
      throw new Error(`指标查询失败：${rejected.reason}`);
    }
    return outcomes.map((item) => (item.status === "fulfilled" ? item.value : 0));
  }

  /** 投递通知（**不**阻塞状态流转，R-34）。 */
  private async notify(
    ctx: AlertTenantScope,
    alertId: string,
    rule: AlertEvaluationRule,
    metricValue: number,
    transition: AlertTransition,
    channels: readonly AlertNotificationChannel[],
  ): Promise<void> {
    if (channels.length === 0) {
      return;
    }
    const payload: AlertNotificationPayload = {
      idempotency_key: `${alertId}:${transition}`,
      alert_id: alertId,
      rule_id: rule.id,
      rule_name: rule.name,
      target_type: rule.target_type,
      target_id: rule.target_id,
      metric: rule.metric,
      metric_value: metricValue,
      threshold: rule.threshold,
      window_sec: rule.window_sec,
      severity: rule.severity,
      transition,
      trace_id: undefined,
    };
    const result = await dispatchAlertNotifications(channels, payload);
    // 投递结果回写 `notify_state`（R-33）。这一步失败**不回滚**已提交的状态迁移——
    // 状态迁移在**上一个事务**里已经落库，回写失败只意味着 `notify_state`
    // 停在 `pending`（"已排队未投递"），实例的生命周期不受影响（R-34）。
    await this.store.recordNotificationResults(ctx, alertId, result.deliveries);
  }
}

/**
 * 取出**上报用的实际值**。
 *
 * `lt` / `lte` 类规则取**最小值**（最接近阈值的那批），其余取**最大值**——
 * 这样 `alerts.metric_value` 记的永远是"最能代表这次越界"的那个数。
 */
function pickReportedValue(values: readonly number[], operator: AlertOperator): number {
  if (values.length === 0) {
    return 0;
  }
  if (operator === "lt" || operator === "lte") {
    return Math.min(...values);
  }
  return Math.max(...values);
}

/** 生成告警实例的消息文本（R-38 要求的字段都在里面）。 */
function buildAlertMessage(
  rule: AlertEvaluationRule,
  metricValue: number,
  action: "none" | "create" | "update" | "resolve" | "retrigger",
): string {
  const target = describeTarget(rule.target_type, rule.target_id);
  const head =
    action === "resolve"
      ? `规则「${rule.name}」已恢复`
      : action === "retrigger"
        ? `规则「${rule.name}」再次触发`
        : `规则「${rule.name}」触发`;
  return (
    `${head}：目标 ${target}，能力 ${rule.metric} 实测 ${metricValue}，` +
    `阈值 ${rule.operator} ${rule.threshold}，窗口 ${rule.window_sec}s，` +
    `严重级别 ${rule.severity}`
  );
}

/** 目标的文字描述（类型 + ID）。 */
function describeTarget(targetType: AlertTargetType, targetId: string | undefined): string {
  if (targetId === undefined) {
    return `${targetType}（全部）`;
  }
  return `${targetType}:${targetId}`;
}

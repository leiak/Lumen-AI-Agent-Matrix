/**
 * 告警评估的**端口**（Port）与数据传输对象。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` §2 / §5（两张表的字段规范）、§6（去抖）、§10（通知）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 7（跨租户枚举 + 逐租户事务）、决策 8（计数与状态同事务）、
 *     决策 13（审计与 outbox）、决策 14（共享逻辑落包）。
 *
 * ## 为什么"同事务"是**端口的义务**，不是实现的细节
 *
 * 决策 8 明确要求：去抖计数与实例状态迁移在**同一事务**内更新。
 * 如果端口暴露的是"改计数"和"改实例"两个独立方法，实现方很容易
 * 分两次事务写——于是出现"实例已恢复、计数没归零"这类**半写**状态，
 * 而下一次评估会把它当成"从未恢复"再走一遍去抖。
 *
 * 所以端口只给**一个**提交方法 `commit()`：一次评估的一次状态变更
 * 要么全成、要么全不成。
 */

import type {
  AlertChannel,
  AlertMetric,
  AlertOperator,
  AlertSeverity,
  AlertTargetType,
} from "../domain/alert-capability";
import type { AlertTransition } from "../domain/alert-evaluation";
import type { AlertTargetBinding } from "../domain/alert-injection";

/** 单个渠道的投递状态（R-33）。 */
export interface AlertNotifyChannelState {
  /** `pending` 已排队未投递 / `sent` 投递成功 / `failed` 投递失败且已达重试上限。 */
  readonly state: "pending" | "sent" | "failed";
  /** 已尝试次数。 */
  readonly attempts: number;
  /** 最后一次失败原因。 */
  readonly last_error: string | null;
  /** 投递成功时刻（ISO 8601）。 */
  readonly sent_at: string | null;
}

/** 引擎读到的**规则**。 */
export interface AlertEvaluationRule {
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  readonly name: string;
  readonly target_type: AlertTargetType;
  readonly target_id: string | undefined;
  readonly metric: AlertMetric;
  readonly operator: AlertOperator;
  readonly threshold: number;
  readonly window_sec: number;
  readonly severity: AlertSeverity;
  readonly channels: readonly AlertChannel[];
  /** 去抖计数（连续满足 / 连续不满足的次数）。 */
  readonly strike_count: number;
  readonly recovery_count: number;
}

/** 引擎读到的**活跃实例**（`firing` / `acked`）。 */
export interface AlertEvaluationInstance {
  readonly id: string;
  readonly rule_id: string;
  readonly status: "firing" | "acked";
  readonly started_at: string;
  readonly ack_by: string | undefined;
  readonly ack_at: string | undefined;
  readonly metric_value: number | undefined;
  readonly message: string;
  readonly notify_state: Readonly<Record<string, AlertNotifyChannelState>>;
}

/** 一次评估的**提交内容**。 */
export interface AlertCommit {
  readonly rule: AlertEvaluationRule;
  /**
   * 本轮涉及的**既有实例** ID（新建时为 `undefined`）。
   *
   * 它让存储实现知道"改哪一条"——`update` / `retrigger` / `resolve`
   * 都是对**同一条**实例的改写（R-36：同一条规则 + 同一个目标最多一条活跃实例）。
   */
  readonly instance_id: string | undefined;
  /** 迁移后的去抖计数。 */
  readonly strike_count: number;
  readonly recovery_count: number;
  /** 本轮动作。 */
  readonly action: "none" | "create" | "update" | "resolve" | "retrigger";
  /** 本轮的实际值（写进 `alerts.metric_value`）。 */
  readonly metric_value: number;
  /** 本轮的消息文本。 */
  readonly message: string;
  /**
   * 本轮发生的**状态迁移**。
   *
   * 它是通知幂等键 `(alert_id, 状态迁移)` 的第二段（决策 11 第 39 条），
   * 也是 `event_outbox.dedupe_key` 的第四段（ADR-0010 决策 3）。
   * 无迁移（`update` / 静默期）时为 `undefined`。
   */
  readonly transition: AlertTransition | undefined;
  /** 恢复时刻（仅 `resolve`）。 */
  readonly resolved_at: string | undefined;
  /** 需要投递通知的渠道（为空表示不通知，R-32）。 */
  readonly notify_channels: readonly AlertChannel[];
}

/**
 * 告警评估的**存储端口**。
 *
 * 实现方（`apps/worker-alert`）负责把它翻译成 PostgreSQL，
 * 并保证 `commit()` 里的**全部**写入在**同一事务**内完成。
 */
export interface AlertEvaluationStore {
  /** 列出该租户下**启用**的规则（禁用规则不评估，R-21）。 */
  listEnabledRules(ctx: AlertTenantScope): Promise<readonly AlertEvaluationRule[]>;

  /** 找出规则当前**活跃**的实例（`firing` / `acked`）；没有则 `undefined`。 */
  findActiveInstance(
    ctx: AlertTenantScope,
    ruleId: string,
  ): Promise<AlertEvaluationInstance | undefined>;

  /**
   * 在**同一事务**内写入：两个去抖计数 + 实例状态迁移 +
   * 状态迁移的审计行与 outbox 事件 + 待投递渠道的 `notify_state`。
   *
   * @returns 落库后的实例（新建时返回新建出来的那个；无实例变更时返回 `undefined`）。
   */
  commit(
    ctx: AlertTenantScope,
    mutation: AlertCommit,
  ): Promise<AlertEvaluationInstance | undefined>;

  /**
   * 回写**投递结果**（R-33 的 `notify_state`）。
   *
   * 它**不在**状态迁移的事务里——投递是外部 IO（HTTP / 邮件），
   * 把它放进事务会让一个卡住的 webhook 把去抖计数的事务一起挂住（R-34）。
   * 所以顺序是：先提交状态（`notify_state` 落 `pending`），再投递，最后回写结果。
   */
  recordNotificationResults(
    ctx: AlertTenantScope,
    alertId: string,
    results: readonly AlertChannelDeliveryResult[],
  ): Promise<void>;
}

/**
 * 目标解析端口：把一条规则翻译成"这一轮要看哪些 agent"。
 *
 * 端口签名带 `ctx`（C-10：仓储方法不得隐式读取租户）。
 */
export interface AlertTargetResolverPort {
  resolve(ctx: AlertTenantScope, rule: AlertEvaluationRule): Promise<AlertTargetBinding>;
}

/**
 * 引擎侧的**租户上下文**。
 *
 * 引擎不是 HTTP 请求，没有用户、没有角色——它只有租户。
 * 这也是 C-10 的落点：每条 SQL 都带 `tenant_id` 条件，
 * 且事务内 `set_config('app.tenant_id', …)` 让 RLS 双重生效。
 */
export interface AlertTenantScope {
  readonly tenant_id: string;
}

/** 通知**内容**（R-38 要求的字段全集）。 */
export interface AlertNotificationPayload {
  /** 通知幂等键 `(alert_id, 状态迁移)`（决策 11 第 39 条）。 */
  readonly idempotency_key: string;
  readonly alert_id: string;
  readonly rule_id: string;
  readonly rule_name: string;
  readonly target_type: AlertTargetType;
  readonly target_id: string | undefined;
  readonly metric: AlertMetric;
  readonly metric_value: number;
  readonly threshold: number;
  readonly window_sec: number;
  readonly severity: AlertSeverity;
  readonly transition: AlertTransition;
  /** 链路标识（若可关联）。 */
  readonly trace_id: string | undefined;
}

/** 单个渠道的投递结果。 */
export interface AlertChannelDeliveryResult {
  readonly channel: AlertChannel;
  readonly state: "pending" | "sent" | "failed";
  readonly attempts: number;
  readonly last_error: string | null;
  readonly sent_at: string | null;
}

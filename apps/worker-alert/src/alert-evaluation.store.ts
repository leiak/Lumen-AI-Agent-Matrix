/**
 * 告警评估的 **PostgreSQL 存储**（`alert_rules` + `alerts`）。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` §2 / §5（两张表的字段规范）、
 *     §6（R-15 ~ R-21 去抖）、§7（R-22 ~ R-25 生命周期）、
 *     §10（R-32 ~ R-38 通知）、§12（R-43 ~ R-48 运行形态）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 8（计数与状态**同事务**）、决策 9（生命周期与抑制）、
 *     决策 13（审计与 outbox）、决策 14（与 API 侧共用 SQL 片段常量）；
 *   - 工程规范 ES-54（禁止 `SELECT *`）、ES-56（每条 SQL 都带 `tenant_id`）。
 *
 * ## 为什么"一次评估 = 一个事务"
 *
 * 决策 8 要求：两个去抖计数与实例状态迁移在**同一事务**内更新。
 * 分成两次写就会出现"实例已恢复、计数没归零"这类**半写**状态——
 * 而下一次评估会把它当成"从未恢复"再走一遍 M=3 的去抖，
 * 于是恢复被推迟整整三轮（3 分钟）。
 *
 * 端口只给**一个**提交方法，实现方也就只可能开**一个**事务。
 *
 * ## 为什么审计与 outbox 也在这一个事务里
 *
 * 状态迁移与"它发生过"这件事必须**同时**成立：
 * 迁移落库了但审计没写 → 排障时看不到"这条告警什么时候触发的"；
 * 审计写了但迁移没落库 → 审计说触发了，告警中心里却没有。
 * 两者都在同一事务里，就不存在"只落了一半"。
 *
 * 引擎**不直发** broker（ES-74）：它只写 `event_outbox`，
 * 由 `worker-outbox` 负责投递到消息总线。
 */

import type { Pool, PoolClient } from "pg";
import { TenantRepository, toIsoString, toNumberOrUndefined } from "@agentvisor/db";
import { newId } from "@agentvisor/protocol";
import type {
  AlertChannelDeliveryResult,
  AlertCommit,
  AlertEvaluationInstance,
  AlertEvaluationRule,
  AlertEvaluationStore,
  AlertTenantScope,
} from "@agentvisor/alert/application";
import type {
  AlertChannel,
  AlertMetric,
  AlertOperator,
  AlertSeverity,
  AlertTargetType,
} from "@agentvisor/alert/domain";
import {
  ALERT_EVENT_DEDUPE_SEPARATOR,
  ALERT_INSERT_COLUMNS,
} from "@agentvisor/alert/infrastructure";

/** 一行 `alert_rules` 的数据库形状。 */
interface AlertRuleRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  readonly name: string;
  readonly target_type: string;
  readonly target_id: string | null;
  readonly metric: string;
  readonly operator: string;
  /** `NUMERIC`——node-postgres 默认返回**字符串**。 */
  readonly threshold: string | number;
  readonly window_sec: number;
  readonly severity: string;
  readonly channels: unknown;
  readonly strike_count: number;
  readonly recovery_count: number;
}

/** 一行 `alerts` 的数据库形状。 */
interface AlertInstanceRow {
  readonly id: string;
  readonly rule_id: string;
  readonly status: string;
  readonly started_at: Date | string;
  readonly ack_by: string | null;
  readonly ack_at: Date | string | null;
  readonly metric_value: string | number | null;
  readonly message: string;
  readonly notify_state: unknown;
}

/** 引擎作为审计主体时使用的标识。 */
const ENGINE_ACTOR_ID = "system";

/** 告警评估的存储实现。 */
export class PostgresAlertEvaluationStore extends TenantRepository implements AlertEvaluationStore {
  constructor(pool: Pool) {
    super(pool);
  }

  /** 列出该租户下**启用**的规则（禁用规则不评估，R-21）。 */
  async listEnabledRules(ctx: AlertTenantScope): Promise<readonly AlertEvaluationRule[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<AlertRuleRow>(
        `SELECT id, tenant_id, project_id, name, target_type, target_id, metric,
                operator, threshold, window_sec, severity, channels,
                strike_count, recovery_count
           FROM alert_rules
          WHERE tenant_id = $1
            AND enabled = true
          ORDER BY id ASC`,
        [ctx.tenant_id],
      );
      return result.rows.map(toAlertRule);
    });
  }

  /** 找出规则当前**活跃**的实例（`firing` / `acked`）。 */
  async findActiveInstance(
    ctx: AlertTenantScope,
    ruleId: string,
  ): Promise<AlertEvaluationInstance | undefined> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<AlertInstanceRow>(
        `SELECT id, rule_id, status, started_at, ack_by, ack_at, metric_value, message, notify_state
           FROM alerts
          WHERE tenant_id = $1
            AND rule_id = $2
            AND status IN ('firing','acked')
          ORDER BY started_at DESC
          LIMIT 1`,
        [ctx.tenant_id, ruleId],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : toAlertInstance(row);
    });
  }

  /**
   * 一次评估的**全部**写入（同一事务）。
   *
   * 顺序：计数 → 实例 → 审计 → outbox。
   * 任何一步失败都**整体回滚**——去抖计数与状态迁移不允许只落一半。
   */
  async commit(
    ctx: AlertTenantScope,
    mutation: AlertCommit,
  ): Promise<AlertEvaluationInstance | undefined> {
    return this.tenantQuery(ctx, async (client) => {
      await this.updateCounters(client, ctx, mutation);
      const instance = await this.applyAction(client, ctx, mutation);
      if (instance !== undefined && mutation.transition !== undefined) {
        await this.writeAudit(client, ctx, mutation, instance);
        await this.writeOutbox(client, ctx, mutation, instance);
      }
      return instance;
    });
  }

  /** 回写投递结果（`notify_state` 的渠道级合并）。 */
  async recordNotificationResults(
    ctx: AlertTenantScope,
    alertId: string,
    results: readonly AlertChannelDeliveryResult[],
  ): Promise<void> {
    if (results.length === 0) {
      return;
    }
    const patch: Record<string, unknown> = {};
    for (const item of results) {
      patch[item.channel] = {
        state: item.state,
        attempts: item.attempts,
        last_error: item.last_error,
        sent_at: item.sent_at,
      };
    }
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `UPDATE alerts
            SET notify_state = notify_state || $3::jsonb
          WHERE tenant_id = $1
            AND id = $2`,
        [ctx.tenant_id, alertId, JSON.stringify(patch)],
      );
    });
  }

  /** 更新两个去抖计数（决策 8：计数挂在规则一侧）。 */
  private async updateCounters(
    client: PoolClient,
    ctx: AlertTenantScope,
    mutation: AlertCommit,
  ): Promise<void> {
    await client.query(
      `UPDATE alert_rules
          SET strike_count = $3,
              recovery_count = $4,
              updated_at = now()
        WHERE tenant_id = $1
          AND id = $2`,
      [ctx.tenant_id, mutation.rule.id, mutation.strike_count, mutation.recovery_count],
    );
  }

  /** 按本轮动作改写实例；无实例变更时返回 `undefined`。 */
  private async applyAction(
    client: PoolClient,
    ctx: AlertTenantScope,
    mutation: AlertCommit,
  ): Promise<AlertEvaluationInstance | undefined> {
    switch (mutation.action) {
      case "create":
        return this.insertInstance(client, ctx, mutation);
      case "update":
        // R-36：条件再次满足时**更新**既有实例，不新建、不改状态、不动 ack。
        return this.patchInstance(client, ctx, mutation, {});
      case "retrigger":
        // R-18：`acked → firing` 回退——清 ack，但 `started_at` 不动（R-24）。
        return this.patchInstance(client, ctx, mutation, { status: "firing", clearAck: true });
      case "resolve":
        // R-17：置 `resolved`；**保留** `ack_by` / `ack_at`——
        // 排障时要能看出"这条告警曾经被谁接手过"（R-48：引擎不得乱动别人的 ack）。
        return this.patchInstance(client, ctx, mutation, { status: "resolved" });
      case "none":
        return undefined;
      default:
        return undefined;
    }
  }

  /** 新建告警实例（`firing`）。 */
  private async insertInstance(
    client: PoolClient,
    ctx: AlertTenantScope,
    mutation: AlertCommit,
  ): Promise<AlertEvaluationInstance> {
    const id = newId("alert");
    const result = await client.query<AlertInstanceRow>(
      `INSERT INTO alerts (${ALERT_INSERT_COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now(), $11, $12, $13, $14::jsonb)
       RETURNING id, rule_id, status, started_at, ack_by, ack_at, metric_value, message, notify_state`,
      [
        id,
        ctx.tenant_id,
        mutation.rule.project_id,
        mutation.rule.id,
        mutation.rule.target_type,
        mutation.rule.target_id ?? null,
        mutation.rule.severity,
        "firing",
        mutation.message,
        mutation.metric_value,
        mutation.resolved_at ?? null,
        null,
        null,
        JSON.stringify(buildPendingNotifyState(mutation.notify_channels)),
      ],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error("告警实例写入后读不回来");
    }
    return toAlertInstance(row);
  }

  /** 改写既有实例（更新 / 重新触发 / 恢复）。 */
  private async patchInstance(
    client: PoolClient,
    ctx: AlertTenantScope,
    mutation: AlertCommit,
    options: { readonly status?: "firing" | "resolved"; readonly clearAck?: boolean },
  ): Promise<AlertEvaluationInstance | undefined> {
    if (mutation.instance_id === undefined) {
      throw new Error("改写实例时缺少 instance_id");
    }
    const result = await client.query<AlertInstanceRow>(
      `UPDATE alerts
          SET message = $4,
              metric_value = $5,
              status = COALESCE($6, status),
              resolved_at = CASE WHEN $6 = 'resolved' THEN $7 ELSE resolved_at END,
              ack_by = CASE WHEN $8 THEN NULL ELSE ack_by END,
              ack_at = CASE WHEN $8 THEN NULL ELSE ack_at END,
              notify_state = notify_state || $9::jsonb
        WHERE tenant_id = $1
          AND id = $2
          AND rule_id = $3
       RETURNING id, rule_id, status, started_at, ack_by, ack_at, metric_value, message, notify_state`,
      [
        ctx.tenant_id,
        mutation.instance_id,
        mutation.rule.id,
        mutation.message,
        mutation.metric_value,
        options.status ?? null,
        mutation.resolved_at ?? null,
        // 只有 `acked → firing` 的回退（R-18）才清 ack；
        // 其余迁移**不得**动别人写入的 `ack_by` / `ack_at`（R-48）。
        options.clearAck === true,
        JSON.stringify(buildPendingNotifyState(mutation.notify_channels)),
      ],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toAlertInstance(row);
  }

  /** 写状态迁移的审计行（`alert.trigger` / `alert.resolve`）。 */
  private async writeAudit(
    client: PoolClient,
    ctx: AlertTenantScope,
    mutation: AlertCommit,
    instance: AlertEvaluationInstance,
  ): Promise<void> {
    const action = mutation.transition === "resolved" ? "alert.resolve" : "alert.trigger";
    await client.query(
      `INSERT INTO audit_events
         (id, tenant_id, project_id, actor_id, actor_type, action,
          resource_type, resource_id, trace_id, ip, user_agent, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, NULL, NULL, $9::jsonb)`,
      [
        newId("audit"),
        ctx.tenant_id,
        mutation.rule.project_id,
        ENGINE_ACTOR_ID,
        "system",
        action,
        "alert",
        instance.id,
        JSON.stringify({
          rule_id: mutation.rule.id,
          severity: mutation.rule.severity,
          metric: mutation.rule.metric,
          metric_value: mutation.metric_value,
          threshold: mutation.rule.threshold,
        }),
      ],
    );
  }

  /** 写 `event_outbox` 事件（引擎**不**直发 broker，ES-74）。 */
  private async writeOutbox(
    client: PoolClient,
    ctx: AlertTenantScope,
    mutation: AlertCommit,
    instance: AlertEvaluationInstance,
  ): Promise<void> {
    const eventType = mutation.transition === "resolved" ? "alert.resolved" : "alert.triggered";
    const dedupeKey = [eventType, "alert", instance.id, mutation.transition ?? "unknown"].join(
      ALERT_EVENT_DEDUPE_SEPARATOR,
    );
    await client.query(
      `INSERT INTO event_outbox
         (id, tenant_id, project_id, event_type, aggregate_type, aggregate_id,
          payload, dedupe_key, status, attempts, next_retry_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, 'pending', 0, now())`,
      [
        newId("event"),
        ctx.tenant_id,
        mutation.rule.project_id,
        eventType,
        "alert",
        instance.id,
        JSON.stringify({
          alert_id: instance.id,
          rule_id: mutation.rule.id,
          rule_name: mutation.rule.name,
          target_type: mutation.rule.target_type,
          target_id: mutation.rule.target_id ?? null,
          severity: mutation.rule.severity,
          metric: mutation.rule.metric,
          metric_value: mutation.metric_value,
          threshold: mutation.rule.threshold,
          window_sec: mutation.rule.window_sec,
          transition: mutation.transition,
          message: mutation.message,
        }),
        dedupeKey,
      ],
    );
  }
}

/** 待投递渠道的初始 `notify_state`（R-33 的 `pending`）。 */
function buildPendingNotifyState(
  channels: readonly AlertChannel[],
): Record<string, { state: string; attempts: number; last_error: null; sent_at: null }> {
  const out: Record<string, { state: string; attempts: number; last_error: null; sent_at: null }> =
    {};
  for (const channel of channels) {
    out[channel] = { state: "pending", attempts: 0, last_error: null, sent_at: null };
  }
  return out;
}

/** 把一行 `alert_rules` 映射成引擎读到的规则。 */
function toAlertRule(row: AlertRuleRow): AlertEvaluationRule {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    name: row.name,
    target_type: row.target_type as AlertTargetType,
    target_id: row.target_id ?? undefined,
    metric: row.metric as AlertMetric,
    operator: row.operator as AlertOperator,
    threshold: Number(row.threshold),
    window_sec: row.window_sec,
    severity: row.severity as AlertSeverity,
    channels: normalizeChannels(row.channels),
    strike_count: row.strike_count,
    recovery_count: row.recovery_count,
  };
}

/** `channels` 是 JSONB 数组；非法形态一律当成"无渠道"（R-32）。 */
function normalizeChannels(raw: unknown): readonly AlertChannel[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is AlertChannel => typeof item === "string");
}

/** 把一行 `alerts` 映射成引擎读到的实例。 */
function toAlertInstance(row: AlertInstanceRow): AlertEvaluationInstance {
  return {
    id: row.id,
    rule_id: row.rule_id,
    status: row.status === "acked" ? "acked" : "firing",
    started_at: toIsoString(row.started_at),
    ack_by: row.ack_by ?? undefined,
    ack_at: row.ack_at === null ? undefined : toIsoString(row.ack_at),
    metric_value: toNumberOrUndefined(row.metric_value),
    message: row.message,
    notify_state: normalizeNotifyState(row.notify_state),
  };
}

/** `notify_state` 是 JSONB 对象；非法形态一律当成空。 */
function normalizeNotifyState(raw: unknown): AlertEvaluationInstance["notify_state"] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {};
  }
  return raw as AlertEvaluationInstance["notify_state"];
}

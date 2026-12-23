/**
 * 告警实例用例（列表 + 确认）。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` R-13（实例是规则值的快照）、R-22（`resolved` 是终态）、
 *     R-23（ack **幂等**）、R-24（ack 不改变 `started_at`）、R-25（ack 从告警反查 `project_id`）；
 *   - `docs/contracts/openapi.yaml` 的 `listAlerts` / `ackAlert` 与 `Alert` schema；
 *   - `docs/platform/audit-events.md` §5 / §6（`alert.ack` 的动作名与 detail 键集合：
 *     `rule_id` / `severity` / `metric` / `metric_value` / `threshold`）。
 *
 * ## 两条贯穿全部用例的规则
 *
 * ① **租户与项目边界来自 `ctx`，不是入参**（C-10）。
 *    命令对象里**没有** `project_id` 字段——调用方无法把告警查到别的项目下。
 *
 * ② **ack 只表达"已有人接手"**，不表达"问题已解决"。
 *    `started_at` 不动（R-24），`resolved` 仍只能由告警引擎在恢复去抖后写入——
 *    人工确认不能把一条还在发生的告警标成"已恢复"。
 *
 * ## 为什么 ack 要读一次规则
 *
 * 审计 detail 要求写 `metric` 与 `threshold`（audit-events §6 的 `alert.*` 行），
 * 而这两个字段**只在规则上**——R-02 明确禁止把规则字段复制到实例里。
 * 所以这里多一个 `AlertRuleRepository` 依赖：不是为了让告警持有规则副本，
 * 而是为了在**写审计的那一刻**取到当时的规则值。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AuditSink } from "../audit/audit-sink";
import type {
  AlertSeverity,
  AlertStatus,
  AlertTargetType,
} from "../../domain/alerting/alert-metric";
import type { AlertRuleRepository } from "./alert-rule.repository";
import type { AlertEntry, AlertFilters, AlertRepository } from "./alert.repository";

/** 告警实例的响应视图（openapi `Alert`）。 */
export interface AlertView {
  readonly id: string;
  readonly rule_id: string;
  /** 快照自规则（R-13）。 */
  readonly target_type: AlertTargetType;
  readonly target_id?: string;
  /** 快照自规则（R-13）。 */
  readonly severity: AlertSeverity;
  readonly status: AlertStatus;
  readonly message: string;
  readonly metric_value?: number;
  readonly started_at: string;
  readonly resolved_at?: string;
  readonly ack_by?: string;
  readonly ack_at?: string;
}

/** 告警列表结果（分页元数据与包络的 `PageMeta` 同形）。 */
export interface ListAlertsResult {
  readonly items: readonly AlertView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 落库记录 → 响应视图。 */
function toView(entry: AlertEntry): AlertView {
  return {
    id: entry.id,
    rule_id: entry.rule_id,
    target_type: entry.target_type,
    target_id: entry.target_id,
    severity: entry.severity,
    status: entry.status,
    message: entry.message,
    metric_value: entry.metric_value,
    started_at: entry.started_at,
    resolved_at: entry.resolved_at,
    ack_by: entry.ack_by,
    ack_at: entry.ack_at,
  };
}

/** 列出告警实例。 */
export class ListAlertsUseCase {
  constructor(private readonly alerts: AlertRepository) {}

  async execute(
    command: {
      readonly filters: AlertFilters;
      readonly page: number;
      readonly page_size: number;
    },
    ctx: RequestContext,
  ): Promise<ListAlertsResult> {
    const result = await this.alerts.list(ctx, command.filters, command.page, command.page_size);
    return {
      items: result.items.map(toView),
      page: command.page,
      page_size: command.page_size,
      total: result.total,
      has_next: command.page * command.page_size < result.total,
    };
  }
}

/** 确认告警。 */
export class AckAlertUseCase {
  constructor(
    private readonly alerts: AlertRepository,
    private readonly rules: AlertRuleRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(command: { readonly alert_id: string }, ctx: RequestContext): Promise<AlertView> {
    const existing = await this.alerts.find(ctx, command.alert_id);
    if (existing === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "告警不存在", {
        alert_id: command.alert_id,
      });
    }

    // `resolved` 是**终态**（R-22）：条件再次满足时引擎会**新建**一条实例，
    // 旧实例不会被复用。所以对终态实例 ack 没有意义——回 `10005`（409），
    // 而不是静默成功（那会让调用方以为"有人处理了这条告警"）。
    if (existing.status === "resolved") {
      throw new PlatformError(ERROR_CODES.CONFLICT, "告警已终结，不能确认", {
        alert_id: existing.id,
        status: existing.status,
      });
    }

    // R-23：ack **幂等**。已 `acked` 的实例再次确认时返回原状态——
    // 不报错、不重复通知、**不重复写审计**（见下）。
    if (existing.status === "acked") {
      return toView(existing);
    }

    const ackAt = new Date().toISOString();
    const acked = await this.alerts.ack(ctx, existing.id, ctx.subject, ackAt);
    if (acked === null) {
      // 写入影响了 0 行：读得到、写不进。只有两种可能——实例在并发窗口里
      // 被删了（→ 不存在），或者状态被别人改了（→ 冲突）。
      // **不能**报成功：那会让调用方以为"这条告警已经有人接手了"。
      const current = await this.alerts.find(ctx, existing.id);
      if (current === null) {
        throw new PlatformError(ERROR_CODES.NOT_FOUND, "告警不存在", {
          alert_id: command.alert_id,
        });
      }
      if (current.status === "acked") {
        // 别人抢先确认了——按 R-23 幂等处理：不报错、不重复写审计。
        return toView(current);
      }
      throw new PlatformError(ERROR_CODES.CONFLICT, "告警状态已变化，不能确认", {
        alert_id: existing.id,
        status: current.status,
      });
    }

    // `metric` / `threshold` 只在规则上（R-02）：写审计时**取当时的规则值**，
    // 而不是让告警实例持有规则副本。
    const rule = await this.rules.find(ctx, acked.rule_id);
    await this.audit.record(ctx, {
      action: "alert.ack",
      resource_type: "alert",
      resource_id: acked.id,
      detail: {
        rule_id: acked.rule_id,
        severity: acked.severity,
        metric: rule?.metric,
        metric_value: acked.metric_value,
        threshold: rule?.threshold,
      },
    });

    return toView(acked);
  }
}

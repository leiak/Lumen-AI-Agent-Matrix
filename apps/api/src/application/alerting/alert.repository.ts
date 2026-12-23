/**
 * 告警实例（`alerts`）的**持久化端口**（Port）。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `alerts` 表（列集与 CHECK 约束）；
 *   - `docs/platform/alert-rules.md` §5（字段规范）、R-01（`alt_` 前缀）、
 *     R-13（`target_type` / `target_id` / `severity` 是规则值的**快照**）、
 *     R-14（`notify_state` 的固定结构）、R-22（`resolved` 是终态）、
 *     R-23（ack 幂等）、R-25（ack 的权限校验从告警**反查** `project_id`）。
 *
 * ## 为什么 `alerts` **不持有**规则的副本字段
 *
 * R-02：阈值、窗口、表达式一律实时从规则读取。`alerts` 里只留
 * **快照语义**的三个字段（`target_type` / `target_id` / `severity`）——
 * 它们记的是"这次告警发生时目标长什么样"，规则改了不影响已产生的实例（R-13）。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AlertSeverity,
  AlertStatus,
  AlertTargetType,
} from "../../domain/alerting/alert-metric";

/** 一条告警实例。 */
export interface AlertEntry {
  /** `alt_` + 26 位 ULID（R-01）。 */
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  /** 来源规则（`alr_`）。 */
  readonly rule_id: string;
  /** 快照自规则（R-13）。 */
  readonly target_type: AlertTargetType;
  readonly target_id: string | undefined;
  /** 快照自规则（R-13）。 */
  readonly severity: AlertSeverity;
  readonly status: AlertStatus;
  /** 人类可读描述（含实际值与阈值）。 */
  readonly message: string;
  /** 触发时的实际值。 */
  readonly metric_value: number | undefined;
  readonly started_at: string;
  readonly resolved_at: string | undefined;
  /** 确认人（OIDC `sub`）。 */
  readonly ack_by: string | undefined;
  readonly ack_at: string | undefined;
  readonly created_at: string;
}

/** 告警列表的过滤条件。 */
export interface AlertFilters {
  readonly status?: AlertStatus;
  readonly severity?: AlertSeverity;
  readonly target_id?: string;
}

/** 告警列表的分页结果。 */
export interface AlertPage {
  readonly items: readonly AlertEntry[];
  readonly total: number;
}

/** 告警实例的持久化端口。 */
export interface AlertRepository {
  /**
   * 列出告警实例（分页）。
   *
   * 租户与项目边界都在 SQL 里收口：`tenant_id` 取自 `ctx`，
   * `project_id` 取自 `ctx.project_id`——调用方不能自己传项目 id。
   */
  list(
    ctx: RequestContext,
    filters: AlertFilters,
    page: number,
    pageSize: number,
  ): Promise<AlertPage>;

  /** 按 id 查一条告警；本租户视野里查不到返回 `null`。 */
  find(ctx: RequestContext, alertId: string): Promise<AlertEntry | null>;

  /**
   * 确认告警：把 `firing` 改成 `acked`，写 `ack_by` / `ack_at`。
   *
   * **幂等**（R-23）：已经是 `acked` 的实例再次确认不报错、不重复通知，
   * 调用方拿回原状态。
   *
   * @returns 更新后的实例；实例不存在返回 `null`。
   */
  ack(
    ctx: RequestContext,
    alertId: string,
    ackBy: string,
    ackAt: string,
  ): Promise<AlertEntry | null>;
}

/**
 * 告警实例的**归属反查**端口（AI-02 / R-25）。
 *
 * `/v1/alerts/{alert_id}/ack` 是 **C 类路径**：路径里没有 `project_id`，
 * 归属项目必须由服务端反查。反查发生在**鉴权之前**（见
 * `apps/api/src/interface/alerting/alert-project-scope.ts`）。
 */
export interface AlertScopeResolver {
  /** 反查告警实例的归属；本租户视野里查不到返回 `null`。 */
  resolveScope(
    ctx: RequestContext,
    alertId: string,
  ): Promise<{
    readonly alert_id: string;
    readonly project_id: string;
    readonly tenant_id: string;
  } | null>;
}

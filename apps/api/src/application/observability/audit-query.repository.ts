/**
 * 审计事件（`audit_events` 表）的**查询端口**。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `audit_events` 表；
 *   - `docs/contracts/openapi.yaml` 的 `listAuditEvents` 与 `AuditEvent` schema；
 *   - `docs/platform/audit-events.md` §6（事件字段与动作枚举）；
 *   - ADR-0006 §29（凭证哈希不入日志、不入审计详情）。
 *
 * ## 写入与读取为什么是两个端口
 *
 * `AuditSink`（`application/audit/audit-sink.ts`）是**写入**端口，负责
 * "落库前脱敏"；这里是**读取**端口，负责"按项目与条件检索"。
 *
 * 拆开的理由是**强制约束的方向不同**：写入端必须**主动**脱敏（少写），
 * 读取端必须**主动**收窄（只读本租户本项目的）。合成一个端口会让
 * "脱敏"这件事变成"调用方自觉"，迟早会被漏掉。
 *
 * ## 读侧不再做二次脱敏
 *
 * 脱敏发生在**写入之前**（`sanitizeAuditDetail`）——落库的 `detail` 已经是
 * 干净的了。读侧再脱一次是**双重保险**，但代价是把"漏写"变成"读不到"，
 * 反而更难排查。这里选择：读侧只做**字段投影**，不做值级改写。
 *
 * @see ../audit/audit-sink.ts 写入端口与脱敏纯函数
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 审计主体类型（DDL CHECK 闭集）。 */
export type AuditActorType = "user" | "system" | "agent";

/** 一条审计事件（openapi `AuditEvent`）。 */
export interface AuditEventRecord {
  readonly id: string;
  readonly tenant_id: string;
  /** 租户级事件没有项目（DDL 允许 `NULL`）。 */
  readonly project_id: string | undefined;
  readonly actor_id: string;
  readonly actor_type: AuditActorType;
  readonly action: string;
  readonly resource_type: string;
  readonly resource_id: string | undefined;
  readonly trace_id: string | undefined;
  readonly ip: string | undefined;
  readonly user_agent: string | undefined;
  /** 结构化详情（写入前已脱敏）。 */
  readonly detail: Record<string, unknown>;
  readonly created_at: string;
}

/** 审计列表的过滤条件（`listAuditEvents` 的查询参数）。 */
export interface AuditEventFilters {
  readonly action?: string;
  readonly actor_id?: string;
  readonly resource_type?: string;
  readonly resource_id?: string;
  /** 时间下界（含），ISO 8601。 */
  readonly range_start?: string;
  /** 时间上界（含），ISO 8601。 */
  readonly range_end?: string;
}

/** 审计列表的分页结果。 */
export interface AuditEventPage {
  readonly items: readonly AuditEventRecord[];
  readonly total: number;
}

/** 审计事件的查询端口。 */
export interface AuditEventQueryRepository {
  /**
   * 列出**本项目**的审计事件（分页）。
   *
   * 租户边界与项目边界都在 SQL 里收口：`tenant_id` 取自 `ctx`，
   * `project_id` 取自 `ctx.project_id`——调用方不能自己传项目 id。
   */
  list(
    ctx: RequestContext,
    filters: AuditEventFilters,
    page: number,
    pageSize: number,
  ): Promise<AuditEventPage>;
}

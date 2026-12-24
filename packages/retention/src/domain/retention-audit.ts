/**
 * 清理作业的**审计口径**。
 *
 * 契约依据：
 *   - `docs/security/data-retention-and-masking.md` §4.1（执行身份、审计）、
 *     §4.3（清理作业骨架）、§3.4（`detail` 键白名单）、DM-15；
 *   - `docs/platform/audit-events.md` §6（`detail` 规范）。
 *
 * ## 一次清理写几条审计
 *
 * **每个（租户，表）一条**。理由是结构性的，不是选择性的：
 *
 *   - `audit_events.tenant_id` 是 `TEXT NOT NULL REFERENCES tenants(id)`，
 *     **不存在**"不属于任何租户"的审计行；
 *   - `audit_events` 在 RLS 列表内，写入必须在带 `app.tenant_id` 的事务里；
 *   - 清理本身按租户分批执行（DM-13 / DM-14），逐租户的删除行数本就是分开的。
 *
 * 所以审计粒度与删除粒度**必须一致**：一次清理一个租户的一张表 = 一条审计。
 * 文档 §4.3 的骨架按"一张表一条"书写，本模块把它落到租户粒度，
 * 记在 [C-131](../../conflict-ledger.md)。
 */

/** 清理审计的 `action`。 */
export const RETENTION_AUDIT_ACTION = "system.retention.cleanup";

/** 清理审计的 `actor_id`（机器主体）。 */
export const RETENTION_AUDIT_ACTOR_ID = "retention-job";

/** 清理审计的 `actor_type`。 */
export const RETENTION_AUDIT_ACTOR_TYPE = "system";

/** 清理审计的 `resource_type`。 */
export const RETENTION_AUDIT_RESOURCE_TYPE = "system";

/**
 * 一条清理审计的内容。
 *
 * `detail` 的键白名单（文档 §3.4）为 `table` 与 `deleted`——
 * 记录**表名**与**删除行数**，用于区分"作业没跑"与"确实没数据"（DM-15）。
 */
export interface RetentionAuditEntry {
  /** 被清理的表名。 */
  readonly table: string;
  /** 本次删除的行数（可为 0）。 */
  readonly deleted: number;
}

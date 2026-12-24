/**
 * 清理审计的**写入端口**（Port）。
 *
 * 契约依据：`docs/security/data-retention-and-masking.md` §4.1 / §4.3 / DM-15、
 * `docs/platform/audit-events.md` §6。
 *
 * ## 口径在领域层，写入在应用层
 *
 * `action` / `actor_type` / `detail` 的**内容**由领域层常量固定
 * （`@agentvisor/retention/domain`），用例层只决定**写不写、写哪张表、删了几行**，
 * infrastructure 层只负责**怎么写进 `audit_events`**。
 *
 * 这样"零行也要写审计"（DM-15）这条规则落在用例层，可以被假实现直接断言，
 * 而不是埋在 SQL 里。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { RetentionAuditEntry } from "../domain/retention-audit";

/** 清理审计的写入端口。 */
export interface RetentionAuditWriter {
  /**
   * 写一条清理审计。
   *
   * 实现必须在带 `app.tenant_id` 的事务里写（`audit_events` 在 RLS 列表内）。
   */
  write(ctx: RequestContext, entry: RetentionAuditEntry): Promise<void>;
}

/**
 * 审计事件的 PostgreSQL 实现。
 *
 * 落点表 `audit_events`（`docs/data/database-ddl.sql` §8）。
 *
 * ## 两条不可让步的规则
 *
 *   ① **写入前脱敏**（ADR-0006 §29 / ES-61）：`detail` 是 JSONB，写进去就是落库。
 *      凭证哈希（`key_hash` / `key_lookup`）虽然是单向的，但它是**稳定的凭证指纹**，
 *      留着等于留下反查材料，因此**整体删除**而不是打码。
 *   ② **租户上下文必带**：`audit_events` 开了 `FORCE ROW LEVEL SECURITY`，
 *      漏设 `app.tenant_id` 会静默写不进去（策略不匹配任何行）。
 *
 * ## `actor_type` 的收敛
 *
 * DDL 的 CHECK 是 `actor_type IN ('user','system','agent')`，
 * 而 `RequestContext.principal_type` 有五值（C-04 的五类认证主体）。
 * 映射规则：
 *
 * | principal_type      | actor_type |
 * |---------------------|------------|
 * | `user`              | `user`     |
 * | `agent`             | `agent`    |
 * | `agent_bootstrap`   | `agent`    |
 * | `internal`          | `system`   |
 * | `platform`          | `system`   |
 */

import type { Pool } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import { newId } from "@agentvisor/protocol";

import {
  sanitizeAuditDetail,
  type AuditActorContext,
  type AuditEvent,
  type AuditSink,
} from "../../application/audit/audit-sink";

/** DDL 允许的 `actor_type` 取值。 */
type StoredActorType = "user" | "system" | "agent";

/** 把认证主体类型收敛成审计表允许的取值。 */
export function toStoredActorType(
  principalType: AuditActorContext["principal_type"],
): StoredActorType {
  switch (principalType) {
    case "user":
      return "user";
    case "agent":
    case "agent_bootstrap":
      return "agent";
    case "internal":
    case "platform":
      return "system";
  }
}

export class PostgresAuditSink implements AuditSink {
  constructor(private readonly pool: Pool) {}

  /** 记录一条审计事件（详情写入前已脱敏）。 */
  async record(ctx: AuditActorContext, event: AuditEvent): Promise<void> {
    const detail = sanitizeAuditDetail(event.detail ?? {});
    await withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, async (client) => {
      await client.query(
        `INSERT INTO audit_events
           (id, tenant_id, project_id, actor_id, actor_type, action,
            resource_type, resource_id, trace_id, detail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
        [
          newId("audit"),
          ctx.tenant_id,
          ctx.project_id,
          ctx.subject,
          toStoredActorType(ctx.principal_type),
          event.action,
          event.resource_type,
          event.resource_id ?? null,
          ctx.trace_id,
          JSON.stringify(detail),
        ],
      );
    });
  }
}

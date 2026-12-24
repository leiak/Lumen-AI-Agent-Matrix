/**
 * 清理审计的 PostgreSQL 实现。
 *
 * **契约依据**：`docs/security/data-retention-and-masking.md` §4.1 / §4.3 / DM-15、
 * §3.4（`detail` 键白名单）、`docs/platform/audit-events.md` §6。
 *
 * ## 三条纪律
 *
 *   ① **逐租户写**：`audit_events.tenant_id` 是 `NOT NULL REFERENCES tenants(id)`，
 *      且该表在 RLS 列表内——审计必须写在带 `app.tenant_id` 的事务里；
 *   ② **`detail` 只有两个键**：`table` 与 `deleted`。白名单之外的键一律不写
 *      （DM-11 / §3.4）；
 *   ③ **只追加**：`audit_events` 不提供 update / delete 接口（DM-12）——
 *      本类只有 `write`，没有别的写入口。
 */

import type { Pool } from "pg";
import { TenantRepository } from "@agentvisor/db";
import { newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  RETENTION_AUDIT_ACTION,
  RETENTION_AUDIT_ACTOR_ID,
  RETENTION_AUDIT_ACTOR_TYPE,
  RETENTION_AUDIT_RESOURCE_TYPE,
  type RetentionAuditEntry,
} from "../domain/retention-audit";
import type { RetentionAuditWriter } from "../application/retention-audit.port";

export class PostgresRetentionAuditWriter extends TenantRepository implements RetentionAuditWriter {
  constructor(pool: Pool) {
    super(pool);
  }

  async write(ctx: RequestContext, entry: RetentionAuditEntry): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `INSERT INTO audit_events (
           id, tenant_id, actor_id, actor_type, action,
           resource_type, resource_id, detail
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          newId("audit"),
          ctx.tenant_id,
          RETENTION_AUDIT_ACTOR_ID,
          RETENTION_AUDIT_ACTOR_TYPE,
          RETENTION_AUDIT_ACTION,
          RETENTION_AUDIT_RESOURCE_TYPE,
          entry.table,
          JSON.stringify({ table: entry.table, deleted: entry.deleted }),
        ],
      );
    });
  }
}

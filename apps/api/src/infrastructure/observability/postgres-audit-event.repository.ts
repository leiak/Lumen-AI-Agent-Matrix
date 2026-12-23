/**
 * 审计事件（`audit_events`）的 PostgreSQL **查询**实现。
 *
 * **强制约束**（与注册链路一致）：
 *   ① 每条 SQL 都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行。
 *
 * ## 为什么只按项目过滤
 *
 * `audit_events.project_id` 允许为 `NULL`——那是**租户级**事件。
 * 本端点是**项目**作用域的（`/v1/projects/{project_id}/audit-events`），
 * 所以只返回 `project_id = ctx.project_id` 的事件。
 *
 * 租户级事件混进来会让"这个项目发生过什么"这个问题失去答案——
 * 审计列表的第一用途是回答"**这个项目**里谁做了什么"。
 *
 * ## 读侧不再做二次脱敏
 *
 * 脱敏发生在**写入之前**（`sanitizeAuditDetail`，ADR-0006 §29）。
 * 落库的 `detail` 已经是干净的；读侧再脱一次会把"漏写"变成"读不到"，
 * 反而更难排查。读侧只做**字段投影**。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AuditActorType,
  AuditEventFilters,
  AuditEventPage,
  AuditEventQueryRepository,
  AuditEventRecord,
} from "../../application/observability/audit-query.repository";

/** 读侧的显式列清单（ES-54：禁止 `SELECT *`）。 */
const AUDIT_EVENT_SELECT_COLUMNS = `ae.id, ae.tenant_id, ae.project_id, ae.actor_id, ae.actor_type,
                                      ae.action, ae.resource_type, ae.resource_id, ae.trace_id,
                                      ae.ip, ae.user_agent, ae.detail, ae.created_at`;

/** 一行 `audit_events` 的数据库形状。 */
interface AuditEventRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string | null;
  readonly actor_id: string;
  readonly actor_type: string;
  readonly action: string;
  readonly resource_type: string;
  readonly resource_id: string | null;
  readonly trace_id: string | null;
  readonly ip: string | null;
  readonly user_agent: string | null;
  readonly detail: Record<string, unknown> | null;
  readonly created_at: Date | string;
}

export class PostgresAuditEventQueryRepository implements AuditEventQueryRepository {
  constructor(private readonly pool: Pool) {}

  async list(
    ctx: RequestContext,
    filters: AuditEventFilters,
    page: number,
    pageSize: number,
  ): Promise<AuditEventPage> {
    return this.tenantQuery(ctx, async (client) => {
      const params: unknown[] = [ctx.tenant_id, ctx.project_id];
      const conditions: string[] = [];

      /** 追加一个过滤参数并返回它的占位符。 */
      const push = (value: unknown): string => {
        params.push(value);
        return `$${params.length}`;
      };

      if (filters.action !== undefined) {
        conditions.push(`AND ae.action = ${push(filters.action)}`);
      }
      if (filters.actor_id !== undefined) {
        conditions.push(`AND ae.actor_id = ${push(filters.actor_id)}`);
      }
      if (filters.resource_type !== undefined) {
        conditions.push(`AND ae.resource_type = ${push(filters.resource_type)}`);
      }
      if (filters.resource_id !== undefined) {
        conditions.push(`AND ae.resource_id = ${push(filters.resource_id)}`);
      }
      if (filters.range_start !== undefined) {
        conditions.push(`AND ae.created_at >= ${push(filters.range_start)}`);
      }
      if (filters.range_end !== undefined) {
        conditions.push(`AND ae.created_at <= ${push(filters.range_end)}`);
      }

      const where = conditions.join(" ");
      const offset = (page - 1) * pageSize;
      params.push(pageSize, offset);
      const limitPlaceholder = `$${params.length - 1}`;
      const offsetPlaceholder = `$${params.length}`;

      const rows = await client.query<AuditEventRow>(
        `SELECT ${AUDIT_EVENT_SELECT_COLUMNS}
           FROM audit_events ae
          WHERE ae.tenant_id = $1
            AND ae.project_id = $2
            ${where}
          ORDER BY ae.created_at DESC, ae.id DESC
          LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
        params,
      );

      const count = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM audit_events ae
          WHERE ae.tenant_id = $1
            AND ae.project_id = $2
            ${where}`,
        params.slice(0, params.length - 2),
      );

      return {
        items: rows.rows.map(toAuditEventRecord),
        total: Number(count.rows[0]?.total ?? "0"),
      };
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

/** 把一行 `audit_events` 映射成领域记录。 */
function toAuditEventRecord(row: AuditEventRow): AuditEventRecord {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id ?? undefined,
    actor_id: row.actor_id,
    actor_type: row.actor_type as AuditActorType,
    action: row.action,
    resource_type: row.resource_type,
    resource_id: row.resource_id ?? undefined,
    trace_id: row.trace_id ?? undefined,
    ip: row.ip ?? undefined,
    user_agent: row.user_agent ?? undefined,
    detail: row.detail ?? {},
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}

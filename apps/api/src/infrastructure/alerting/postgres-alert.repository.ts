/**
 * 告警实例（`alerts`）的 PostgreSQL 实现。
 *
 * **强制约束**（与注册链路一致）：
 *   ① 每条 SQL 都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行。
 *
 * ## ack 的 SQL 为什么长这样
 *
 * ```sql
 * UPDATE alerts
 *    SET status = 'acked',
 *        ack_by = COALESCE(ack_by, $4),
 *        ack_at = COALESCE(ack_at, $5)
 *  WHERE tenant_id = $1 AND project_id = $2 AND id = $3
 *    AND status <> 'resolved'
 * ```
 *
 * 三个细节各自对应一条契约：
 *
 *   ① `status <> 'resolved'`——`resolved` 是**终态**（R-22）。
 *      少了这一句，一次迟到的 ack 会把一条已经恢复的告警**改回** `acked`，
 *      生命周期图上那条 `resolved --> [*]` 的边就断了。
 *
 *   ② `COALESCE(ack_by, $4)`——ack 在数据库层也是**幂等**的（R-23）：
 *      重复 ack 不会把"第一个接手的人"覆盖成"最后一个点确认的人"。
 *      出了问题该找谁，要看**第一个**接手的人。
 *
 *   ③ `RETURNING`——确认后的视图直接来自数据库，
 *      而不是"读出来 → 改 → 写回去 → 再读一遍"。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AlertSeverity,
  AlertStatus,
  AlertTargetType,
} from "../../domain/alerting/alert-metric";
import type {
  AlertEntry,
  AlertFilters,
  AlertPage,
  AlertRepository,
  AlertScopeResolver,
} from "../../application/alerting/alert.repository";

/** `alerts` 的显式列清单（ES-54：禁止 `SELECT *`）。 */
const ALERT_COLUMNS = `id, tenant_id, project_id, rule_id, target_type, target_id, severity,
                        status, message, metric_value, started_at, resolved_at, ack_by, ack_at,
                        created_at`;

/** 一行 `alerts` 的数据库形状。 */
interface AlertRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  readonly rule_id: string;
  readonly target_type: string;
  readonly target_id: string | null;
  readonly severity: string;
  readonly status: string;
  readonly message: string;
  /** `NUMERIC`——node-postgres 默认返回**字符串**。 */
  readonly metric_value: string | number | null;
  readonly started_at: Date | string;
  readonly resolved_at: Date | string | null;
  readonly ack_by: string | null;
  readonly ack_at: Date | string | null;
  readonly created_at: Date | string;
}

/** 把 `TIMESTAMPTZ` 归一成 ISO 字符串。 */
function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

/** 把一行 `alerts` 映射成领域记录。 */
function toAlertEntry(row: AlertRow): AlertEntry {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    rule_id: row.rule_id,
    target_type: row.target_type as AlertTargetType,
    target_id: row.target_id ?? undefined,
    severity: row.severity as AlertSeverity,
    status: row.status as AlertStatus,
    message: row.message,
    metric_value: row.metric_value === null ? undefined : Number(row.metric_value),
    started_at: toIso(row.started_at),
    resolved_at: row.resolved_at === null ? undefined : toIso(row.resolved_at),
    ack_by: row.ack_by ?? undefined,
    ack_at: row.ack_at === null ? undefined : toIso(row.ack_at),
    created_at: toIso(row.created_at),
  };
}

export class PostgresAlertRepository implements AlertRepository {
  constructor(private readonly pool: Pool) {}

  async list(
    ctx: RequestContext,
    filters: AlertFilters,
    page: number,
    pageSize: number,
  ): Promise<AlertPage> {
    return this.tenantQuery(ctx, async (client) => {
      const params: unknown[] = [ctx.tenant_id, ctx.project_id];
      const conditions: string[] = [];

      /** 追加一个过滤参数并返回它的占位符。 */
      const push = (value: unknown): string => {
        params.push(value);
        return `$${params.length}`;
      };

      if (filters.status !== undefined) {
        conditions.push(`AND status = ${push(filters.status)}`);
      }
      if (filters.severity !== undefined) {
        conditions.push(`AND severity = ${push(filters.severity)}`);
      }
      if (filters.target_id !== undefined) {
        conditions.push(`AND target_id = ${push(filters.target_id)}`);
      }

      const where = conditions.join(" ");
      const offset = (page - 1) * pageSize;
      params.push(pageSize, offset);
      const limitPlaceholder = `$${params.length - 1}`;
      const offsetPlaceholder = `$${params.length}`;

      const rows = await client.query<AlertRow>(
        `SELECT ${ALERT_COLUMNS}
           FROM alerts
          WHERE tenant_id = $1
            AND project_id = $2
            ${where}
          ORDER BY started_at DESC, id DESC
          LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
        params,
      );

      const count = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM alerts
          WHERE tenant_id = $1
            AND project_id = $2
            ${where}`,
        params.slice(0, params.length - 2),
      );

      return {
        items: rows.rows.map(toAlertEntry),
        total: Number(count.rows[0]?.total ?? "0"),
      };
    });
  }

  async find(ctx: RequestContext, alertId: string): Promise<AlertEntry | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<AlertRow>(
        `SELECT ${ALERT_COLUMNS}
           FROM alerts
          WHERE tenant_id = $1
            AND project_id = $2
            AND id = $3
          LIMIT 1`,
        [ctx.tenant_id, ctx.project_id, alertId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toAlertEntry(row);
    });
  }

  async ack(
    ctx: RequestContext,
    alertId: string,
    ackBy: string,
    ackAt: string,
  ): Promise<AlertEntry | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<AlertRow>(
        `UPDATE alerts
            SET status = 'acked',
                ack_by = COALESCE(ack_by, $4),
                ack_at = COALESCE(ack_at, $5)
          WHERE tenant_id = $1
            AND project_id = $2
            AND id = $3
            AND status <> 'resolved'
        RETURNING ${ALERT_COLUMNS}`,
        [ctx.tenant_id, ctx.project_id, alertId, ackBy, ackAt],
      );
      const row = result.rows[0];
      return row === undefined ? null : toAlertEntry(row);
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

/**
 * 告警实例的**归属反查**（PostgreSQL 实现）。
 *
 * `/v1/alerts/{alert_id}/ack` 是 **C 类路径**：路径里没有 `project_id`，
 * 归属项目必须由服务端反查（AI-02 / R-25）。
 *
 * ## 为什么这里**不**按 `project_id` 过滤
 *
 * 反查发生在**鉴权之前**——那时还没有"当前项目"这个概念
 * （`ctx.project_id` 恒为空串，见 `interface/http/project-scope.ts`）。
 * 反查 SQL 只按 `tenant_id` + 资源 id 过滤：找到的那条告警**自己**带着归属项目。
 *
 * ## 为什么查不到是 404 而不是 403
 *
 * 查不到 = 这条告警**在本租户视野里不存在**（真没有，或属于别的租户——
 * 对调用方是同一件事：与你无关）。返回 `10004`（404）。
 * 查到了但调用方在归属项目里没有角色 → `403`，由 `AuthorizationService` 判定。
 */
export class PostgresAlertScopeResolver implements AlertScopeResolver {
  constructor(private readonly pool: Pool) {}

  async resolveScope(
    ctx: RequestContext,
    alertId: string,
  ): Promise<{
    readonly alert_id: string;
    readonly project_id: string;
    readonly tenant_id: string;
  } | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{
        id: string;
        project_id: string;
        tenant_id: string;
      }>(
        `SELECT id, project_id, tenant_id
           FROM alerts
          WHERE tenant_id = $1
            AND id = $2
          LIMIT 1`,
        [ctx.tenant_id, alertId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return {
        alert_id: row.id,
        project_id: row.project_id,
        tenant_id: row.tenant_id,
      };
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

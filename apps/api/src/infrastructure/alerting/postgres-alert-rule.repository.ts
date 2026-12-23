/**
 * 告警规则（`alert_rules`）的 PostgreSQL 实现。
 *
 * **强制约束**（与注册链路一致）：
 *   ① 每条 SQL 都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行。
 *
 * ## 为什么 `expr` 由应用层算好再落库
 *
 * R-06 / R-07：表达式是**平台预置**的语义，用户不能自定义。
 * 所以本层不"生成"表达式——它只负责把应用层算好的那串文本原样存进去。
 * 这样"表达式模板"这件事只有一个真源（`domain/alerting/alert-metric.ts`），
 * 而不是一个藏在 SQL 里的拼接逻辑。
 *
 * ## 为什么 `channels` 要显式 `::jsonb`
 *
 * `channels` 是 JSONB 列。node-postgres 会把 JS 数组序列化成 JSON 字符串，
 * 但**不带类型标注**时 PostgreSQL 会把它当成 `unknown` 类型再推断——
 * 在某些上下文里推断会失败（`column "channels" is of type jsonb but expression is of type text`）。
 * 显式标注 `::jsonb` 把这件事钉死，不依赖推断。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AlertMetric,
  AlertOperator,
  AlertSeverity,
  AlertTargetType,
} from "../../domain/alerting/alert-metric";
import type {
  AlertRuleEntry,
  AlertRulePage,
  AlertRuleRepository,
  AlertTargetResolver,
} from "../../application/alerting/alert-rule.repository";

/** `alert_rules` 的显式列清单（ES-54：禁止 `SELECT *`）。 */
const ALERT_RULE_COLUMNS = `id, tenant_id, project_id, name, target_type, target_id, metric,
                             operator, threshold, window_sec, severity, channels, expr, enabled,
                             created_by, created_at, updated_at`;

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
  readonly channels: string[] | null;
  readonly expr: string | null;
  readonly enabled: boolean;
  readonly created_by: string;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

/** 把 `TIMESTAMPTZ` 归一成 ISO 字符串。 */
function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

/** 把一行 `alert_rules` 映射成领域记录。 */
function toAlertRuleEntry(row: AlertRuleRow): AlertRuleEntry {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    name: row.name,
    target_type: row.target_type as AlertTargetType,
    target_id: row.target_id ?? undefined,
    metric: row.metric as AlertMetric,
    operator: row.operator as AlertOperator,
    // `NUMERIC` 回来是字符串，直接塞进 `threshold` 会让 JSON 序列化出 `"0.05"`。
    threshold: Number(row.threshold),
    window_sec: row.window_sec,
    severity: row.severity as AlertSeverity,
    channels: row.channels ?? [],
    expr: row.expr ?? undefined,
    enabled: row.enabled,
    created_by: row.created_by,
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

export class PostgresAlertRuleRepository implements AlertRuleRepository {
  constructor(private readonly pool: Pool) {}

  async list(ctx: RequestContext, page: number, pageSize: number): Promise<AlertRulePage> {
    return this.tenantQuery(ctx, async (client) => {
      const offset = (page - 1) * pageSize;
      const rows = await client.query<AlertRuleRow>(
        `SELECT ${ALERT_RULE_COLUMNS}
           FROM alert_rules
          WHERE tenant_id = $1
            AND project_id = $2
          ORDER BY created_at DESC, id DESC
          LIMIT $3 OFFSET $4`,
        [ctx.tenant_id, ctx.project_id, pageSize, offset],
      );

      const count = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM alert_rules
          WHERE tenant_id = $1
            AND project_id = $2`,
        [ctx.tenant_id, ctx.project_id],
      );

      return {
        items: rows.rows.map(toAlertRuleEntry),
        total: Number(count.rows[0]?.total ?? "0"),
      };
    });
  }

  async find(ctx: RequestContext, ruleId: string): Promise<AlertRuleEntry | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<AlertRuleRow>(
        `SELECT ${ALERT_RULE_COLUMNS}
           FROM alert_rules
          WHERE tenant_id = $1
            AND project_id = $2
            AND id = $3
          LIMIT 1`,
        [ctx.tenant_id, ctx.project_id, ruleId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toAlertRuleEntry(row);
    });
  }

  async insert(ctx: RequestContext, entry: AlertRuleEntry): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `INSERT INTO alert_rules
           (id, tenant_id, project_id, name, target_type, target_id, metric, operator,
            threshold, window_sec, severity, channels, expr, enabled, created_by,
            created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15, $16, $17)`,
        [
          entry.id,
          entry.tenant_id,
          entry.project_id,
          entry.name,
          entry.target_type,
          entry.target_id ?? null,
          entry.metric,
          entry.operator,
          entry.threshold,
          entry.window_sec,
          entry.severity,
          JSON.stringify(entry.channels),
          entry.expr ?? null,
          entry.enabled,
          entry.created_by,
          entry.created_at,
          entry.updated_at,
        ],
      );
    });
  }

  async update(
    ctx: RequestContext,
    ruleId: string,
    entry: AlertRuleEntry,
  ): Promise<AlertRuleEntry | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<AlertRuleRow>(
        `UPDATE alert_rules
            SET name = $3,
                target_type = $4,
                target_id = $5,
                metric = $6,
                operator = $7,
                threshold = $8,
                window_sec = $9,
                severity = $10,
                channels = $11::jsonb,
                expr = $12,
                enabled = $13,
                updated_at = $14
          WHERE tenant_id = $1
            AND project_id = $2
            AND id = $15
        RETURNING ${ALERT_RULE_COLUMNS}`,
        [
          ctx.tenant_id,
          ctx.project_id,
          entry.name,
          entry.target_type,
          entry.target_id ?? null,
          entry.metric,
          entry.operator,
          entry.threshold,
          entry.window_sec,
          entry.severity,
          JSON.stringify(entry.channels),
          entry.expr ?? null,
          entry.enabled,
          entry.updated_at,
          ruleId,
        ],
      );
      const row = result.rows[0];
      return row === undefined ? null : toAlertRuleEntry(row);
    });
  }

  async delete(ctx: RequestContext, ruleId: string): Promise<string | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string }>(
        `DELETE FROM alert_rules
          WHERE tenant_id = $1
            AND project_id = $2
            AND id = $3
        RETURNING id`,
        [ctx.tenant_id, ctx.project_id, ruleId],
      );
      return result.rows[0]?.id ?? null;
    });
  }

  async countAlerts(ctx: RequestContext, ruleId: string): Promise<number> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM alerts
          WHERE tenant_id = $1
            AND project_id = $2
            AND rule_id = $3`,
        [ctx.tenant_id, ctx.project_id, ruleId],
      );
      return Number(result.rows[0]?.total ?? "0");
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

/**
 * 告警目标的**存在性**校验（PostgreSQL 实现）。
 *
 * ## 为什么 `agent` 的判定落在"部署"上
 *
 * `agents` 是**租户级目录**（C-06），回答不了"在本项目里吗"。
 * 真正把智能体绑到项目上的是 `agent_deployments`——
 * 所以 `target_type='agent'` 的判定是"**该智能体在本项目下有部署**"。
 *
 * ## 为什么排除 `status='deleted'`
 *
 * 部署是**软删除**的（`status='deleted'` + `deleted_at`）。
 * 一条已删除的部署不算"存在的监控目标"——
 * 否则规则会指向一个用户已经删掉的东西，而且永远等不到告警。
 */
export class PostgresAlertTargetResolver implements AlertTargetResolver {
  constructor(private readonly pool: Pool) {}

  async exists(
    ctx: RequestContext,
    targetType: AlertTargetType,
    targetId: string,
  ): Promise<boolean> {
    // `project` 作用域就是当前项目本身，不需要查库。
    if (targetType === "project") {
      return true;
    }

    const column = targetType === "agent" ? "agent_id" : "id";
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1
             FROM agent_deployments
            WHERE tenant_id = $1
              AND project_id = $2
              AND ${column} = $3
              AND status <> 'deleted'
         ) AS exists`,
        [ctx.tenant_id, ctx.project_id, targetId],
      );
      return result.rows[0]?.exists ?? false;
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

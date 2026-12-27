/**
 * 项目概览读模型的 PostgreSQL 实现。
 *
 * **强制约束**：
 *   ① 每条 SQL 都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 六组聚合在**同一个事务**里读出（概览的九张卡必须是同一时刻的快照）。
 *
 * **契约依据**：`docs/conflict-ledger.md` C-143（概览口径的裁决）、
 * `docs/engineering/observability-slo.md` SLI-01 / SLI-02。
 *
 * ## 为什么在线 / 离线要按**智能体**而不是按部署统计
 *
 * 概览页的「在线占比」分母是**智能体数**（console-views §13.5）。
 * 若在线数按部署计，一个部署了三份的智能体会让占比超过 100%。
 * 所以这里先用 `GROUP BY agent_id` 折叠到智能体粒度，
 * 再回答「这个智能体**有没有**在线部署」。
 */

import type { Pool } from "pg";
import { TenantRepository, toNumberOrNull } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  ProjectOverviewErrorCount,
  ProjectOverviewRepository,
  ProjectOverviewSnapshot,
} from "../../application/observability/project-overview.repository";

/** Top 错误的条数上限（概览是「概况」，不是明细表）。 */
const TOP_ERROR_LIMIT = 10;

export class PostgresProjectOverviewRepository
  extends TenantRepository
  implements ProjectOverviewRepository
{
  constructor(pool: Pool) {
    super(pool);
  }

  async load(
    ctx: RequestContext,
    projectId: string,
    windowStart: string,
  ): Promise<ProjectOverviewSnapshot> {
    return this.tenantQuery(ctx, async (client) => {
      const project = await client.query<{ name: string; display_name: string | null }>(
        `SELECT p.name, p.display_name
           FROM projects p
          WHERE p.tenant_id = $1
            AND p.id = $2`,
        [ctx.tenant_id, projectId],
      );

      const environments = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM environments e
          WHERE e.tenant_id = $1
            AND e.project_id = $2`,
        [ctx.tenant_id, projectId],
      );

      const agents = await client.query<{
        agent_count: string;
        online_count: string;
        offline_count: string;
      }>(
        `WITH scoped AS (
           SELECT d.agent_id,
                  bool_or(d.runtime_status = 'online') AS has_online,
                  bool_or(d.runtime_status = 'offline') AS has_offline
             FROM agent_deployments d
            WHERE d.tenant_id = $1
              AND d.project_id = $2
              AND d.status <> 'deleted'
              AND d.deleted_at IS NULL
            GROUP BY d.agent_id
         )
         SELECT count(*) AS agent_count,
                (count(*) FILTER (WHERE has_online)) AS online_count,
                (count(*) FILTER (WHERE NOT has_online AND has_offline)) AS offline_count
           FROM scoped`,
        [ctx.tenant_id, projectId],
      );

      const calls = await client.query<{
        today_calls: string;
        success_rate: string | null;
        p99_latency_ms: number | null;
      }>(
        `SELECT count(*) AS today_calls,
                (count(*) FILTER (WHERE cr.result = 'success'))::numeric
                  / NULLIF(count(*), 0) AS success_rate,
                percentile_cont(0.99) WITHIN GROUP (ORDER BY cr.duration_ms) AS p99_latency_ms
           FROM call_records cr
          WHERE cr.tenant_id = $1
            AND cr.project_id = $2
            AND cr.call_kind <> 'debug'
            AND cr.started_at >= $3`,
        [ctx.tenant_id, projectId, windowStart],
      );

      const alerts = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM alerts al
          WHERE al.tenant_id = $1
            AND al.project_id = $2
            AND al.status = 'firing'`,
        [ctx.tenant_id, projectId],
      );

      const topErrors = await client.query<{ code: number; total: string }>(
        `SELECT cr.biz_code AS code, count(*) AS total
           FROM call_records cr
          WHERE cr.tenant_id = $1
            AND cr.project_id = $2
            AND cr.call_kind <> 'debug'
            AND cr.result <> 'success'
            AND cr.biz_code IS NOT NULL
            AND cr.started_at >= $3
          GROUP BY cr.biz_code
          ORDER BY total DESC, cr.biz_code
          LIMIT $4`,
        [ctx.tenant_id, projectId, windowStart, TOP_ERROR_LIMIT],
      );

      const projectRow = project.rows[0];
      const agentRow = agents.rows[0];
      const callRow = calls.rows[0];
      const alertRow = alerts.rows[0];

      // 显示名优先，为空回落内部名（console-views §2.5 的全局唯一呈现）。
      const rawName =
        projectRow === undefined ? null : (projectRow.display_name ?? projectRow.name) || null;

      return {
        project_name: rawName,
        environment_count: toNumberOrNull(environments.rows[0]?.total ?? null) ?? 0,
        agent_count: toNumberOrNull(agentRow?.agent_count ?? null) ?? 0,
        online_count: toNumberOrNull(agentRow?.online_count ?? null) ?? 0,
        offline_count: toNumberOrNull(agentRow?.offline_count ?? null) ?? 0,
        today_calls: toNumberOrNull(callRow?.today_calls ?? null) ?? 0,
        success_rate: callRow?.success_rate ?? null,
        p99_latency_ms: toNumberOrNull(callRow?.p99_latency_ms ?? null),
        alert_count: toNumberOrNull(alertRow?.total ?? null) ?? 0,
        top_errors: topErrors.rows.map((row): ProjectOverviewErrorCount => ({
          code: row.code,
          count: toNumberOrNull(row.total ?? null) ?? 0,
        })),
      };
    });
  }
}

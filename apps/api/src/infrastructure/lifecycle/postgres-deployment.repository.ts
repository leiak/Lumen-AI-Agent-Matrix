/**
 * 部署参数更新的 PostgreSQL 实现。
 *
 * **强制约束**（与注册链路一致）：
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import { newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  DeploymentPatch,
  DeploymentRecord,
  DeploymentRepository,
  DeploymentStatusTransition,
} from "../../application/lifecycle/deployment.repository";

/** `agent_deployments` 的行形状。 */
interface DeploymentRow {
  readonly id: string;
  readonly agent_id: string;
  readonly version_id: string;
  readonly environment_id: string;
  readonly project_id: string;
  readonly status: string;
  readonly weight: number;
  readonly display_name_override: string | null;
  readonly updated_at: Date | string;
}

/** `agent_deployments` 的显式列清单（ES-54）。 */
const DEPLOYMENT_COLUMNS = `id, agent_id, version_id, environment_id, project_id,
                               status, weight, display_name_override, updated_at`;

/** 把 `TIMESTAMPTZ` 归一成 ISO 字符串。 */
function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

export class PostgresDeploymentRepository implements DeploymentRepository {
  constructor(private readonly pool: Pool) {}

  async findDeployment(
    ctx: RequestContext,
    agentId: string,
    deploymentId: string,
  ): Promise<DeploymentRecord | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<DeploymentRow>(
        `SELECT ${DEPLOYMENT_COLUMNS}
           FROM agent_deployments
          WHERE tenant_id = $1
            AND agent_id = $2
            AND id = $3
            AND status <> 'deleted'
          LIMIT 1`,
        [ctx.tenant_id, agentId, deploymentId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return {
        deployment_id: row.id,
        agent_id: row.agent_id,
        version_id: row.version_id,
        environment_id: row.environment_id,
        project_id: row.project_id,
        status: row.status,
        weight: row.weight,
        display_name_override: row.display_name_override ?? undefined,
        updated_at: toIso(row.updated_at),
      };
    });
  }

  async updateDeployment(
    ctx: RequestContext,
    deploymentId: string,
    patch: DeploymentPatch,
  ): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [ctx.tenant_id, deploymentId];

    if (patch.weight !== undefined) {
      params.push(patch.weight);
      sets.push(`weight = $${params.length}`);
    }
    if (patch.display_name_override !== undefined) {
      // `null` 表示清除覆盖（落库写 NULL，而不是空串）。
      params.push(patch.display_name_override);
      sets.push(`display_name_override = $${params.length}`);
    }
    if (sets.length === 0) {
      return;
    }

    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `UPDATE agent_deployments
            SET ${sets.join(", ")},
                updated_at = now()
          WHERE tenant_id = $1
            AND id = $2`,
        params,
      );
    });
  }

  async transitionDeploymentStatus(
    ctx: RequestContext,
    deploymentId: string,
    transition: DeploymentStatusTransition,
  ): Promise<boolean> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query(
        `UPDATE agent_deployments
            SET status = $4,
                runtime_status = $5,
                updated_at = now()
          WHERE tenant_id = $1
            AND id = $2
            AND status = $3`,
        [
          ctx.tenant_id,
          deploymentId,
          transition.from_status,
          transition.to_status,
          transition.runtime_status,
        ],
      );
      // 影响 0 行 = 期望态在"读"与"写"之间被别人改过（乐观锁未命中）。
      return result.rowCount === 1;
    });
  }

  async upsertDeploymentConfig(
    ctx: RequestContext,
    deploymentId: string,
    config: Record<string, unknown>,
  ): Promise<void> {
    const entries = Object.entries(config);
    if (entries.length === 0) {
      return;
    }
    await this.tenantQuery(ctx, async (client) => {
      for (const [key, value] of entries) {
        await client.query(
          `INSERT INTO agent_config_items
             (id, tenant_id, scope_type, scope_id, key, value_json, version, created_by)
           VALUES ($1, $2, 'deployment', $3, $4, $5::jsonb, 1, $6)
           ON CONFLICT (tenant_id, scope_type, scope_id, key)
           DO UPDATE SET value_json = EXCLUDED.value_json,
                         version = agent_config_items.version + 1,
                         updated_at = now()`,
          [newId("config"), ctx.tenant_id, deploymentId, key, JSON.stringify(value), ctx.subject],
        );
      }
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

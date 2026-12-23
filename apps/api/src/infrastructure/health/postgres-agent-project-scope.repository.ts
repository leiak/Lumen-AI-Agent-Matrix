/**
 * 智能体项目归属查询的 PostgreSQL 实现。
 *
 * **强制约束**：显式带 `tenant_id` 条件（ES-56）、不用 `SELECT *`（ES-54）、
 * 语句在带租户上下文的事务里执行。
 *
 * 真源是 `agent_deployments`——它是"项目 ↔ 智能体"的绑定表；
 * `agents` 表是租户级目录（C-06），回答不了"在本项目里吗"。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AgentProjectScopeRepository } from "../../application/health/agent-project-scope.repository";

export class PostgresAgentProjectScopeRepository implements AgentProjectScopeRepository {
  constructor(private readonly pool: Pool) {}

  async existsInProject(ctx: RequestContext, agentId: string, projectId: string): Promise<boolean> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1
             FROM agent_deployments
            WHERE tenant_id = $1
              AND project_id = $2
              AND agent_id = $3
              AND status <> 'deleted'
         ) AS exists`,
        [ctx.tenant_id, projectId, agentId],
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

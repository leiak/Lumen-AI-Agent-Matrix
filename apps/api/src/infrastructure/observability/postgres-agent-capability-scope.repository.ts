/**
 * 智能体能力白名单查询的 PostgreSQL 实现。
 *
 * **强制约束**：显式带 `tenant_id` 条件（ES-56）、不用 `SELECT *`（ES-54）、
 * 语句在带租户上下文的事务里执行（RLS 兜底）。
 *
 * ## 真源说明
 *
 * `agent_versions.manifest` 是能力声明的**唯一真源**（C-49），
 * `capabilities` 表只是**派生索引**（同事务重建，可重建）。
 * 这里读派生索引是刻意的：它是**结构化**的，能直接按名字过滤；
 * 去解析 manifest 的 JSON 会把"平台自己的索引"变成"运行时解析契约"，
 * 与 ADR-0002 的冻结机制冲突。
 *
 * ## 为什么按**部署**过滤而不是按智能体
 *
 * 能力是**版本级**的（`capabilities.agent_version_id`），而"这个智能体在
 * 本项目里是什么"是**部署级**的事实。所以要经过 `agent_deployments` 收口：
 *   - 部署绑定**项目 ↔ 智能体 ↔ 版本**；
 *   - 同一智能体在同项目下可能有多个版本（灰度），取它们的**并集**——
 *     一个能力只要在任一在投版本里声明过，就算"已声明"。
 *
 * 已删除的部署不参与（`status <> 'deleted'`）：下线的版本不该继续扩大白名单。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AgentCapabilityScopeRepository } from "../../application/observability/log-query.usecase";

export class PostgresAgentCapabilityScopeRepository implements AgentCapabilityScopeRepository {
  constructor(private readonly pool: Pool) {}

  async listDeclaredCapabilities(
    ctx: RequestContext,
    agentId: string,
    projectId: string,
  ): Promise<readonly string[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ name: string }>(
        `SELECT DISTINCT c.name
           FROM capabilities c
           JOIN agent_deployments d
             ON d.version_id = c.agent_version_id
            AND d.tenant_id = c.tenant_id
          WHERE c.tenant_id = $1
            AND d.project_id = $2
            AND d.agent_id = $3
            AND d.status <> 'deleted'
          ORDER BY c.name`,
        [ctx.tenant_id, projectId, agentId],
      );
      return result.rows.map((row) => row.name);
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

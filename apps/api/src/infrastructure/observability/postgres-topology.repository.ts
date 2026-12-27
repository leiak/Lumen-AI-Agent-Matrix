/**
 * 拓扑图读模型的 PostgreSQL 实现。
 *
 * **强制约束**：
 *   ① 每条 SQL 都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）——显式列出每一列；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行
 *      （`TenantRepository.tenantQuery`）。
 *
 * **契约依据**：`docs/conflict-ledger.md` C-142（拓扑节点与边的语义裁决）。
 *
 * ## 为什么能力要单独查一次
 *
 * `capabilities` 挂在**版本**上（`agent_version_id`），而部署可能横跨多个版本，
 * 所以能力集合是「部署所用版本」的并集——SQL 侧用 `= ANY($2::text[])` 一次取回，
 * 避免按部署逐条查（那是 N+1）。
 */

import type { Pool } from "pg";
import { TenantRepository } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  TopologyAgentRow,
  TopologyCapabilityRow,
  TopologyDependencyRow,
  TopologyDeploymentRow,
  TopologyEnvironmentRow,
  TopologyProjectRow,
  TopologyRepository,
} from "../../application/observability/topology.repository";

/** `projects` 的显式列清单（ES-54）。 */
const PROJECT_COLUMNS = "p.id, p.name, p.display_name";

/** `environments` 的显式列清单（ES-54）。 */
const ENVIRONMENT_COLUMNS = "e.id, e.name, e.display_name";

/** 部署的显式列清单（ES-54）。 */
const DEPLOYMENT_COLUMNS = `d.id AS deployment_id, d.environment_id, d.agent_id, d.version_id,
                             v.version, d.runtime_status,
                             a.name AS agent_name, a.display_name AS agent_display_name`;

/** 能力的显式列清单（ES-54）。 */
const CAPABILITY_COLUMNS = `c.id, c.agent_version_id, c.name,
                            c.supports_stream, c.supports_async, c.dangerous`;

/** 依赖的显式列清单（ES-54）。 */
const DEPENDENCY_COLUMNS = `ad.id, ad.source_agent_id, ad.source_capability,
                            ad.target_agent_id, ad.target_capability, ad.kind, ad.source`;

/** 智能体的显式列清单（ES-54）。 */
const AGENT_COLUMNS = "a.id, a.name, a.display_name";

export class PostgresTopologyRepository extends TenantRepository implements TopologyRepository {
  constructor(pool: Pool) {
    super(pool);
  }

  async findProject(ctx: RequestContext, projectId: string): Promise<TopologyProjectRow | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{
        id: string;
        name: string;
        display_name: string | null;
      }>(
        `SELECT ${PROJECT_COLUMNS}
           FROM projects p
          WHERE p.tenant_id = $1
            AND p.id = $2`,
        [ctx.tenant_id, projectId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return { id: row.id, name: row.name, display_name: row.display_name };
    });
  }

  async listEnvironments(
    ctx: RequestContext,
    projectId: string,
    environmentId?: string,
  ): Promise<readonly TopologyEnvironmentRow[]> {
    return this.tenantQuery(ctx, async (client) => {
      const params: unknown[] = [ctx.tenant_id, projectId];
      const condition = environmentId === undefined ? "" : "AND e.id = $3";
      if (environmentId !== undefined) {
        params.push(environmentId);
      }
      const result = await client.query<{
        id: string;
        name: string;
        display_name: string | null;
      }>(
        `SELECT ${ENVIRONMENT_COLUMNS}
           FROM environments e
          WHERE e.tenant_id = $1
            AND e.project_id = $2
            ${condition}
          ORDER BY e.created_at, e.id`,
        params,
      );
      return result.rows.map((row) => ({
        id: row.id,
        name: row.name,
        display_name: row.display_name,
      }));
    });
  }

  async listDeployments(
    ctx: RequestContext,
    projectId: string,
    environmentId?: string,
  ): Promise<readonly TopologyDeploymentRow[]> {
    return this.tenantQuery(ctx, async (client) => {
      const params: unknown[] = [ctx.tenant_id, projectId];
      const condition = environmentId === undefined ? "" : "AND d.environment_id = $3";
      if (environmentId !== undefined) {
        params.push(environmentId);
      }
      const result = await client.query<{
        deployment_id: string;
        environment_id: string;
        agent_id: string;
        version_id: string;
        version: string;
        runtime_status: string;
        agent_name: string;
        agent_display_name: string | null;
      }>(
        `SELECT ${DEPLOYMENT_COLUMNS}
           FROM agent_deployments d
           JOIN agents a
             ON a.id = d.agent_id
            AND a.tenant_id = d.tenant_id
           JOIN agent_versions v
             ON v.id = d.version_id
            AND v.tenant_id = d.tenant_id
          WHERE d.tenant_id = $1
            AND d.project_id = $2
            AND d.status <> 'deleted'
            AND d.deleted_at IS NULL
            ${condition}
          ORDER BY d.created_at, d.id`,
        params,
      );
      return result.rows.map((row) => ({
        deployment_id: row.deployment_id,
        environment_id: row.environment_id,
        agent_id: row.agent_id,
        version_id: row.version_id,
        version: row.version,
        runtime_status: row.runtime_status,
        agent_name: row.agent_name,
        agent_display_name: row.agent_display_name,
      }));
    });
  }

  async listCapabilities(
    ctx: RequestContext,
    versionIds: readonly string[],
  ): Promise<readonly TopologyCapabilityRow[]> {
    if (versionIds.length === 0) {
      return [];
    }
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{
        id: string;
        agent_version_id: string;
        name: string;
        supports_stream: boolean;
        supports_async: boolean;
        dangerous: boolean;
      }>(
        `SELECT ${CAPABILITY_COLUMNS}
           FROM capabilities c
          WHERE c.tenant_id = $1
            AND c.agent_version_id = ANY($2::text[])
          ORDER BY c.agent_version_id, c.name`,
        [ctx.tenant_id, [...versionIds]],
      );
      return result.rows.map((row) => ({
        id: row.id,
        agent_version_id: row.agent_version_id,
        name: row.name,
        supports_stream: row.supports_stream,
        supports_async: row.supports_async,
        dangerous: row.dangerous,
      }));
    });
  }

  async listDependencies(
    ctx: RequestContext,
    projectId: string,
  ): Promise<readonly TopologyDependencyRow[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{
        id: string;
        source_agent_id: string;
        source_capability: string | null;
        target_agent_id: string;
        target_capability: string | null;
        kind: string;
        source: string;
      }>(
        `SELECT ${DEPENDENCY_COLUMNS}
           FROM agent_dependencies ad
          WHERE ad.tenant_id = $1
            AND ad.project_id = $2
          ORDER BY ad.created_at, ad.id`,
        [ctx.tenant_id, projectId],
      );
      return result.rows.map((row) => ({
        id: row.id,
        source_agent_id: row.source_agent_id,
        source_capability: row.source_capability,
        target_agent_id: row.target_agent_id,
        target_capability: row.target_capability,
        kind: row.kind === "business_dep" ? "business_dep" : "runtime_dep",
        source: row.source === "observed" ? "observed" : "manifest",
      }));
    });
  }

  async listAgents(
    ctx: RequestContext,
    agentIds: readonly string[],
  ): Promise<readonly TopologyAgentRow[]> {
    if (agentIds.length === 0) {
      return [];
    }
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string; name: string; display_name: string | null }>(
        `SELECT ${AGENT_COLUMNS}
           FROM agents a
          WHERE a.tenant_id = $1
            AND a.id = ANY($2::text[])
          ORDER BY a.id`,
        [ctx.tenant_id, [...agentIds]],
      );
      return result.rows.map((row) => ({
        id: row.id,
        name: row.name,
        display_name: row.display_name,
      }));
    });
  }
}

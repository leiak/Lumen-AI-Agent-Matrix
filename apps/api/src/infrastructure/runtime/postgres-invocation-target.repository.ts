/**
 * 调用链路读模型的 PostgreSQL 实现：智能体 → 路由候选 → 能力声明。
 *
 * **强制约束**（与注册链路一致）：
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行；
 *   ④ 状态过滤与能力过滤**都在 SQL 里**（C-107）——领域层不重复过滤。
 *
 * ## 路由作用域是 (project, environment, agent)
 *
 * 调用的 URL 里**没有环境段**（`/v1/projects/{project_id}/agents/{agent_id}/invoke`），
 * 但路由作用域含环境。裁决 **C-112**：调用落在**项目的默认环境**上——
 *
 *   ① `projects.settings.default_environment`（项目级显式指定）优先；
 *   ② 否则 `environments.is_default = true`；
 *   ③ 否则取该项目**最早创建**的环境（保证确定性，不依赖行序）。
 *
 * 三条规则都收敛到一条 SQL 的 `ORDER BY`，因此同一项目在任何节点上算出的
 * 候选集完全一致——这是灰度可复现的前提。
 *
 * ## `capabilities` 是派生索引
 *
 * `agent_versions.manifest` 是唯一真源（C-49），`capabilities` 表是同事务重建的
 * 派生索引。因此"该版本是否声明了这个能力"可以直接用 `EXISTS` 判。
 */

import type { Pool } from "pg";
import { TenantRepository } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  readInvocationRoute,
  type AgentInvocationScope,
  type CapabilityDeclaration,
  type InvocationCandidates,
  type InvocationRoute,
} from "@agentvisor/agent-runtime";

import type { InvocationTargetRepository } from "../../application/runtime/invocation.repository";

/** `agent_deployments` + `environments` + `agent_versions` 的行形状。 */
interface DeploymentRouteRow {
  readonly id: string;
  readonly agent_id: string;
  readonly version_id: string;
  readonly environment_id: string;
  readonly environment_name: string;
  readonly weight: number;
  readonly config: Record<string, unknown> | null;
  readonly status: string;
  readonly manifest: Record<string, unknown> | null;
  /** 该版本是否声明了被查询的能力（`EXISTS` 的结果）。 */
  readonly capable: boolean;
  /** 该部署下的一个实例（优先健康的）；没有实例时为 `null`。 */
  readonly instance_id: string | null;
}

/** `agents` 的行形状（`findAgentScope`）。 */
interface AgentScopeRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly status: string;
  readonly project_id: string;
}

/** `capabilities` 的行形状。 */
interface CapabilityRow {
  readonly name: string;
  readonly input_schema: Record<string, unknown> | null;
  readonly output_schema: Record<string, unknown> | null;
  readonly supports_stream: boolean;
  readonly supports_async: boolean;
  /** 高危标记（编排的 `allow_dangerous` 治理依据）。 */
  readonly dangerous: boolean;
}

/**
 * 路由候选集查询。
 *
 * 一条 SQL 同时给出：候选部署、是否具备能力、部署下的实例。
 * `status IN ('enabled','disabled')`——`draft` / `registering` / `deprecated`
 * / `deleted` 都**不参与**路由（`deprecated` 表示已废弃，`deleted` 是软删）。
 */
const CANDIDATE_SQL = `
  WITH scope_env AS (
    SELECT e.id
      FROM environments e
      JOIN projects p ON p.id = e.project_id AND p.tenant_id = e.tenant_id
     WHERE e.tenant_id = $1
       AND e.project_id = $2
       AND p.deleted_at IS NULL
     ORDER BY (CASE WHEN p.settings->>'default_environment' = e.name THEN 0 ELSE 1 END),
              e.is_default DESC,
              e.created_at ASC
     LIMIT 1
  )
  SELECT d.id,
         d.agent_id,
         d.version_id,
         d.environment_id,
         e.name AS environment_name,
         d.weight,
         d.config,
         d.status,
         v.manifest,
         EXISTS (SELECT 1
                   FROM capabilities c
                  WHERE c.tenant_id = d.tenant_id
                    AND c.agent_version_id = d.version_id
                    AND c.name = $4) AS capable,
         (SELECT i.id
            FROM agent_instances i
           WHERE i.tenant_id = d.tenant_id
             AND i.deployment_id = d.id
           ORDER BY (i.health_status = 'healthy') DESC, i.created_at ASC
           LIMIT 1) AS instance_id
    FROM agent_deployments d
    JOIN environments e ON e.id = d.environment_id AND e.tenant_id = d.tenant_id
    JOIN agent_versions v ON v.id = d.version_id AND v.tenant_id = d.tenant_id
   WHERE d.tenant_id = $1
     AND d.project_id = $2
     AND d.agent_id = $3
     AND d.environment_id = (SELECT id FROM scope_env)
     AND d.status IN ('enabled', 'disabled')
   ORDER BY d.created_at ASC`;

/** 按部署 ID 取一条路由（不走灰度选路，C-109）。 */
const ROUTE_SQL = `
  SELECT d.id,
         d.agent_id,
         d.version_id,
         d.environment_id,
         e.name AS environment_name,
         d.weight,
         d.config,
         d.status,
         v.manifest,
         TRUE AS capable,
         (SELECT i.id
            FROM agent_instances i
           WHERE i.tenant_id = d.tenant_id
             AND i.deployment_id = d.id
           ORDER BY (i.health_status = 'healthy') DESC, i.created_at ASC
           LIMIT 1) AS instance_id
    FROM agent_deployments d
    JOIN environments e ON e.id = d.environment_id AND e.tenant_id = d.tenant_id
    JOIN agent_versions v ON v.id = d.version_id AND v.tenant_id = d.tenant_id
   WHERE d.tenant_id = $1
     AND d.id = $2
     AND d.status <> 'deleted'
   LIMIT 1`;

/** 智能体归属反查（项目优先取"当前请求的项目"）。 */
const AGENT_SCOPE_SQL = `
  SELECT a.id,
         a.tenant_id,
         a.status,
         COALESCE(d.project_id, $3) AS project_id
    FROM agents a
    LEFT JOIN LATERAL (
      SELECT dp.project_id
        FROM agent_deployments dp
       WHERE dp.tenant_id = a.tenant_id
         AND dp.agent_id = a.id
         AND dp.status <> 'deleted'
       ORDER BY (dp.project_id = $3) DESC, dp.created_at ASC
       LIMIT 1
    ) d ON true
   WHERE a.tenant_id = $1
     AND a.id = $2
     AND a.deleted_at IS NULL
     AND a.status <> 'deleted'
   LIMIT 1`;

/** 能力声明查询。 */
const CAPABILITY_SQL = `
  SELECT name,
         input_schema,
         output_schema,
         supports_stream,
         supports_async,
         dangerous
    FROM capabilities
   WHERE tenant_id = $1
     AND agent_version_id = $2
     AND name = $3
   LIMIT 1`;

export class PostgresInvocationTargetRepository
  extends TenantRepository
  implements InvocationTargetRepository
{
  constructor(pool: Pool) {
    super(pool);
  }

  async findAgentScope(ctx: RequestContext, agentId: string): Promise<AgentInvocationScope | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<AgentScopeRow>(AGENT_SCOPE_SQL, [
        ctx.tenant_id,
        agentId,
        ctx.project_id,
      ]);
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return {
        agent_id: row.id,
        project_id: row.project_id,
        tenant_id: row.tenant_id,
        status: row.status,
      };
    });
  }

  async listCandidates(
    ctx: RequestContext,
    agentId: string,
    capability: string,
  ): Promise<InvocationCandidates> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<DeploymentRouteRow>(CANDIDATE_SQL, [
        ctx.tenant_id,
        ctx.project_id,
        agentId,
        capability,
      ]);

      const capable: InvocationRoute[] = [];
      let enabledCount = 0;
      let disabledCount = 0;

      for (const row of result.rows) {
        if (row.status === "enabled") {
          enabledCount += 1;
          if (row.capable) {
            capable.push(toRoute(row));
          }
        } else if (row.status === "disabled") {
          disabledCount += 1;
        }
      }

      return {
        capable,
        enabled_count: enabledCount,
        disabled_count: disabledCount,
      };
    });
  }

  async findCapability(
    ctx: RequestContext,
    versionId: string,
    capability: string,
  ): Promise<CapabilityDeclaration | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<CapabilityRow>(CAPABILITY_SQL, [
        ctx.tenant_id,
        versionId,
        capability,
      ]);
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return {
        name: row.name,
        input_schema: row.input_schema ?? {},
        output_schema: row.output_schema ?? {},
        supports_stream: row.supports_stream,
        supports_async: row.supports_async,
        dangerous: row.dangerous,
      };
    });
  }

  async findRoute(ctx: RequestContext, deploymentId: string): Promise<InvocationRoute | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<DeploymentRouteRow>(ROUTE_SQL, [
        ctx.tenant_id,
        deploymentId,
      ]);
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return toRoute(row);
    });
  }
}

/**
 * 把一行部署映射成路由（Manifest 是 `base_url` 等字段的唯一真源）。
 *
 * 映射规则**住在 `@agentvisor/agent-runtime`**（`readInvocationRoute`）——
 * 编排 agent 节点走同一份翻译，两边的"缺省语义"因此必然一致。
 */
function toRoute(row: DeploymentRouteRow): InvocationRoute {
  return readInvocationRoute({
    deployment_id: row.id,
    agent_id: row.agent_id,
    version_id: row.version_id,
    weight: row.weight,
    instance_id: row.instance_id ?? undefined,
    environment_id: row.environment_id,
    environment_name: row.environment_name,
    config: row.config ?? {},
    manifest: row.manifest ?? {},
  });
}

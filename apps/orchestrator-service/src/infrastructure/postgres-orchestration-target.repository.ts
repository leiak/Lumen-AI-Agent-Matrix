/**
 * 编排调用目标的 PostgreSQL 实现（智能体 → 路由候选 → 能力声明 → 子编排）。
 *
 * **强制约束**（与注册、调用链路一致）：
 *   ① 每条 SQL 都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行；
 *   ④ 状态过滤与能力过滤**都在 SQL 里**（C-107）——领域层不重复过滤。
 *
 * ## 与 api 的调用目标仓储的**三处**不同
 *
 *   ① **按名字找智能体**（编排的 DSL 写的是 `agent_name`）；
 *   ② **环境是显式的**（`environment_id` 必传）——编排跑在哪个环境由编排决定，
 *      不走"项目默认环境"那套回落；
 *   ③ **多一条子编排查询**（`subflow` 节点要按名字加载另一份 DSL）。
 *
 * 但**行的翻译**（Manifest → 路由）用的是同一份
 * `@agentvisor/agent-runtime` 的 `readInvocationRoute`——缺省语义只有一处。
 */

import type { Pool } from "pg";
import { TenantRepository, toBooleanOrNull } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";
import {
  readInvocationRoute,
  type AgentInvocationScope,
  type CapabilityDeclaration,
  type InvocationCandidates,
  type InvocationRoute,
} from "@agentvisor/agent-runtime";

import type {
  OrchestrationSubflowDefinition,
  OrchestrationTargetRepository,
} from "../application/orchestration-target.repository";

/** 部署路由行的形状。 */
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

/** `agents` 的行形状。 */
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
  readonly supports_stream: boolean | null;
  readonly supports_async: boolean | null;
  /** 高危标记（编排 `allow_dangerous` 闸门的依据）。 */
  readonly dangerous: boolean | null;
}

/** `orchestrations` 的行形状（子编排）。 */
interface SubflowRow {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly dsl: unknown;
}

/**
 * 智能体归属反查。
 *
 * `project_id` 取**该环境下有部署**的那条部署的项目——编排只关心
 * "这个环境里有没有它"。
 */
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
         AND dp.environment_id = $4
         AND dp.status <> 'deleted'
       ORDER BY dp.created_at ASC
       LIMIT 1
    ) d ON true
   WHERE a.tenant_id = $1
     AND a.name = $2
     AND a.deleted_at IS NULL
     AND a.status <> 'deleted'
   LIMIT 1`;

/**
 * 路由候选集查询。
 *
 * 走 `agents.name` 反查部署；`status IN ('enabled','disabled')`——
 * `draft` / `registering` / `deprecated` / `deleted` 都**不参与**路由。
 */
const CANDIDATE_SQL = `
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
    JOIN agents a ON a.id = d.agent_id AND a.tenant_id = d.tenant_id
    JOIN environments e ON e.id = d.environment_id AND e.tenant_id = d.tenant_id
    JOIN agent_versions v ON v.id = d.version_id AND v.tenant_id = d.tenant_id
   WHERE d.tenant_id = $1
     AND d.project_id = $2
     AND d.environment_id = $3
     AND a.name = $5
     AND a.deleted_at IS NULL
     AND d.status IN ('enabled', 'disabled')
   ORDER BY d.created_at ASC`;

/** 钉死路由：按 `agent_id`（可带 `version`）取一条部署。 */
const PINNED_SQL = `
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
     AND d.project_id = $2
     AND d.environment_id = $3
     AND d.agent_id = $4
     AND d.status IN ('enabled', 'disabled')
     AND ($5::text IS NULL OR v.version = $5)
   ORDER BY d.created_at ASC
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

/** 子编排查询（按名字，取最近更新的一份）。 */
const SUBFLOW_SQL = `
  SELECT id, name, version, dsl
    FROM orchestrations
   WHERE tenant_id = $1
     AND project_id = $2
     AND environment_id = $3
     AND name = $4
     AND status IN ('draft', 'active')
   ORDER BY updated_at DESC, id DESC
   LIMIT 1`;

export class PostgresOrchestrationTargetRepository
  extends TenantRepository
  implements OrchestrationTargetRepository
{
  constructor(pool: Pool) {
    super(pool);
  }

  async findAgent(
    ctx: RequestContext,
    agentName: string,
    environmentId: string,
  ): Promise<AgentInvocationScope | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<AgentScopeRow>(AGENT_SCOPE_SQL, [
        ctx.tenant_id,
        agentName,
        ctx.project_id,
        environmentId,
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
    agentName: string,
    capability: string,
    environmentId: string,
  ): Promise<InvocationCandidates> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<DeploymentRouteRow>(CANDIDATE_SQL, [
        ctx.tenant_id,
        ctx.project_id,
        environmentId,
        capability,
        agentName,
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

      return { capable, enabled_count: enabledCount, disabled_count: disabledCount };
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
        supports_stream: toBooleanOrNull(row.supports_stream) ?? false,
        supports_async: toBooleanOrNull(row.supports_async) ?? false,
        dangerous: toBooleanOrNull(row.dangerous) ?? false,
      };
    });
  }

  async findPinnedDeployment(
    ctx: RequestContext,
    agentId: string,
    version: string | undefined,
    environmentId: string,
  ): Promise<InvocationRoute | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<DeploymentRouteRow>(PINNED_SQL, [
        ctx.tenant_id,
        ctx.project_id,
        environmentId,
        agentId,
        version ?? null,
      ]);
      const row = result.rows[0];
      return row === undefined ? null : toRoute(row);
    });
  }

  async findSubflow(
    ctx: RequestContext,
    name: string,
    environmentId: string,
  ): Promise<OrchestrationSubflowDefinition | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<SubflowRow>(SUBFLOW_SQL, [
        ctx.tenant_id,
        ctx.project_id,
        environmentId,
        name,
      ]);
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return {
        id: row.id,
        name: row.name,
        version: row.version,
        dsl: row.dsl,
      };
    });
  }
}

/**
 * 把一行部署映射成路由（Manifest 是 `base_url` 等字段的唯一真源）。
 *
 * 映射规则**住在 `@agentvisor/agent-runtime`**（`readInvocationRoute`）——
 * 编排 agent 节点与 api 直调走同一份翻译，两边的"缺省语义"因此必然一致。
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

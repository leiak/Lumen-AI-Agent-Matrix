/**
 * 智能体目录仓储的 PostgreSQL 实现。
 *
 * **强制约束**（与注册链路一致，违反任意一条都会被门禁或评审打回）：
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56：RLS 是兜底，不是应用层校验）；
 *   ② 禁止 `SELECT *`（ES-54）：显式列清单，列变更必须是一次显式改动；
 *   ③ 需要原子性的写操作在**同一个事务**里完成（CT-56 软删除 + 部署废弃、
 *      CT-57 版本 + 能力 + `latest_active_version_id` + 审计）；
 *   ④ `UPDATE` 只拼**白名单列**——调用方传什么都不能改到别的列上。
 *
 * ## 列表为什么一行一个"部署"而不是一行一个"智能体"
 *
 * 目录对象（`agents`）是**租户级**的，项目级的是它的部署绑定（`agent_deployments`）。
 * 控制台列表要展示的列里有 `environment_id` / `deployment_id` / `version_id` /
 * `weight`——它们都是部署的属性。所以列表以部署为主表（`agent_deployments d`），
 * JOIN 回目录对象与版本。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import { newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { sanitizeAuditDetail } from "../../application/audit/audit-sink";
import type {
  ActiveVersionSnapshot,
  AgentCatalogRecord,
  AgentCatalogRepository,
  AgentCredentialStatus,
  AgentDependencyRow,
  AgentDeploymentRef,
  AgentDetailRecord,
  AgentEndpoints,
  AgentFieldPatch,
  AgentListFilters,
  AgentListPage,
  AgentListRow,
  ExistingVersion,
  PersistVersionInput,
  PersistVersionResult,
} from "../../application/catalog/agent-catalog.repository";
import type { VersionSummary } from "../../application/lifecycle/version-lifecycle.repository";
import type { CapabilityProjection } from "../../application/registration/registration.repository";
import { asRecord, optionalString, prop } from "../../application/shared/record";
import type {
  AgentCatalogStatus,
  AgentType,
  RuntimeStatus,
} from "../../domain/catalog/agent-catalog";
import { toStoredActorType } from "../audit/postgres-audit-sink";

/** 目录对象的显式列清单（ES-54）。 */
const AGENT_COLUMNS = `a.id, a.name, a.display_name, a.type, a.vendor, a.description,
                       a.tags, a.owner_team, a.status, a.latest_active_version_id,
                       a.created_at, a.updated_at`;

/** 版本的显式列清单。 */
const VERSION_COLUMNS = `id, agent_id, version, status, manifest_hash, changelog,
                           to_char(deprecate_after, 'YYYY-MM-DD') AS deprecate_after,
                           to_char(retire_after, 'YYYY-MM-DD') AS retire_after,
                           created_at`;

/** 指标统计窗口（秒）。控制台的 QPS / 错误率 / P99 都是"最近 5 分钟"。 */
const METRIC_WINDOW_SECONDS = 300;

/**
 * 可写列白名单。
 *
 * 键是**对外的字段名**（`AgentUpdate` 的字段），值是数据库列名。
 * 两边分开是为了：将来加别名时不必改 SQL，而加列时必须显式加进这张表。
 */
const UPDATABLE_COLUMNS: Readonly<Record<string, string>> = {
  display_name: "display_name",
  description: "description",
  tags: "tags",
  owner_team: "owner_team",
  status: "status",
};

/** `agents` 的行形状。 */
interface AgentRow {
  readonly id: string;
  readonly name: string;
  readonly display_name: string | null;
  readonly type: string;
  readonly vendor: string | null;
  readonly description: string | null;
  readonly tags: string[] | null;
  readonly owner_team: string | null;
  readonly status: string;
  readonly latest_active_version_id: string | null;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

/** 列表行的行形状。 */
interface AgentListRowShape extends AgentRow {
  readonly deployment_id: string;
  readonly version_id: string;
  readonly version: string;
  readonly environment_id: string;
  readonly runtime_status: string;
  readonly weight: number;
  readonly calls: string | number | null;
  readonly errors: string | number | null;
  readonly p99_latency_ms: string | number | null;
  readonly last_heartbeat_at: Date | string | null;
}

/** 部署绑定的行形状（含版本 Manifest，用于取接入端点）。 */
interface DeploymentRow {
  readonly id: string;
  readonly version_id: string;
  readonly version: string;
  readonly environment_id: string;
  readonly runtime_status: string;
  readonly weight: number;
  readonly manifest: Record<string, unknown>;
}

/** 能力派生索引的行形状。 */
interface CapabilityRow {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly input_schema: Record<string, unknown>;
  readonly output_schema: Record<string, unknown>;
  readonly supports_stream: boolean;
  readonly supports_async: boolean;
  readonly dangerous: boolean;
  readonly tags: string[] | null;
}

/** 依赖边的行形状。 */
interface DependencyRow {
  readonly source_agent_id: string;
  readonly source_capability: string | null;
  readonly target_agent_id: string;
  readonly target_capability: string | null;
  readonly kind: string;
  readonly source: string;
}

/** 把 `TIMESTAMPTZ` 归一成 ISO 字符串。 */
function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

/** 把可空的 `TIMESTAMPTZ` 归一成 ISO 字符串。 */
function toIsoOrUndefined(value: Date | string | null): string | undefined {
  return value === null ? undefined : toIso(value);
}

/** 把数据库里的 `DATE` 归一成 `YYYY-MM-DD`。 */
function toDateString(value: string | null): string | undefined {
  return value === null ? undefined : value.slice(0, 10);
}

/** 把类型字符串收敛成类型闭集（数据库有 CHECK，兜底防脏数据）。 */
function toAgentType(value: string): AgentType {
  switch (value) {
    case "llm_agent":
    case "workflow_agent":
    case "api_agent":
    case "rpa_agent":
    case "human_agent":
    case "tool_agent":
      return value;
    default:
      return "api_agent";
  }
}

/** 把状态字符串收敛成目录状态闭集。 */
function toCatalogStatus(value: string): AgentCatalogStatus {
  if (value === "archived" || value === "deleted") {
    return value;
  }
  return "active";
}

/** 把运行时状态字符串收敛成派生态闭集（C-91）。 */
function toRuntimeStatus(value: string): RuntimeStatus {
  switch (value) {
    case "online":
    case "degraded":
    case "offline":
    case "disabled":
      return value;
    default:
      return "unknown";
  }
}

/** 把依赖边的两个枚举收敛成闭集。 */
function toDependencyKind(value: string): "runtime_dep" | "business_dep" {
  return value === "runtime_dep" ? "runtime_dep" : "business_dep";
}

/** 把依赖边的来源收敛成闭集。 */
function toDependencySource(value: string): "manifest" | "observed" {
  return value === "observed" ? "observed" : "manifest";
}

/** 目录行 → 目录对象。 */
function toCatalogRecord(row: AgentRow): AgentCatalogRecord {
  return {
    agent_id: row.id,
    name: row.name,
    display_name: row.display_name ?? undefined,
    type: toAgentType(row.type),
    vendor: row.vendor ?? undefined,
    description: row.description ?? undefined,
    tags: row.tags ?? [],
    owner_team: row.owner_team ?? undefined,
    status: toCatalogStatus(row.status),
    latest_active_version_id: row.latest_active_version_id ?? undefined,
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

/** 列表行 → 列表行（指标换算成可读的数值）。 */
function toListRow(row: AgentListRowShape): AgentListRow {
  const calls = Number(row.calls ?? 0);
  const errors = Number(row.errors ?? 0);
  const p99 =
    row.p99_latency_ms === null || row.p99_latency_ms === undefined
      ? undefined
      : Number(row.p99_latency_ms);
  return {
    ...toCatalogRecord(row),
    deployment_id: row.deployment_id,
    version_id: row.version_id,
    version: row.version,
    environment_id: row.environment_id,
    runtime_status: toRuntimeStatus(row.runtime_status),
    weight: row.weight,
    qps: calls === 0 ? 0 : Number((calls / METRIC_WINDOW_SECONDS).toFixed(3)),
    error_rate: calls === 0 ? 0 : Number((errors / calls).toFixed(4)),
    p99_latency_ms: p99,
    last_heartbeat_at: toIsoOrUndefined(row.last_heartbeat_at),
  };
}

/** 能力行 → 能力派生索引。 */
function toCapability(row: CapabilityRow): CapabilityProjection {
  return {
    capability_id: row.id,
    name: row.name,
    description: row.description ?? undefined,
    input_schema: row.input_schema,
    output_schema: row.output_schema,
    supports_stream: row.supports_stream,
    supports_async: row.supports_async,
    dangerous: row.dangerous,
    tags: row.tags ?? [],
  };
}

/** 版本行 → 版本概要。 */
function toVersionSummary(row: {
  id: string;
  agent_id: string;
  version: string;
  status: string;
  manifest_hash: string;
  changelog: string | null;
  deprecate_after: string | null;
  retire_after: string | null;
  created_at: Date | string;
}): VersionSummary {
  const status = row.status === "deprecated" || row.status === "retired" ? row.status : "active";
  return {
    version_id: row.id,
    agent_id: row.agent_id,
    version: row.version,
    status,
    manifest_hash: row.manifest_hash,
    changelog: row.changelog ?? undefined,
    deprecate_after: toDateString(row.deprecate_after),
    retire_after: toDateString(row.retire_after),
    created_at: toIso(row.created_at),
  };
}

/** 从 Manifest 的 `runtime` 段取接入端点。 */
function toEndpoints(manifest: Record<string, unknown> | undefined): AgentEndpoints | undefined {
  if (manifest === undefined) {
    return undefined;
  }
  const runtime = asRecord(prop(manifest, "runtime"));
  return {
    base_url: optionalString(runtime["base_url"]),
    invoke_path: optionalString(runtime["invoke_path"]),
    health_path: optionalString(runtime["health_path"]),
    contract_mode: optionalString(runtime["contract_mode"]),
    adapter: optionalString(runtime["adapter"]),
  };
}

/**
 * 列表的过滤条件拼装。
 *
 * 过滤条件**全部走占位符**——值绝不拼进 SQL 文本。
 */
function buildFilters(filters: AgentListFilters, params: unknown[]): string {
  const conditions: string[] = [];
  const push = (value: unknown): string => {
    params.push(value);
    return `$${params.length}`;
  };
  if (filters.environment !== undefined) {
    conditions.push(`AND d.environment_id = ${push(filters.environment)}`);
  }
  if (filters.type !== undefined) {
    conditions.push(`AND a.type = ${push(filters.type)}`);
  }
  if (filters.runtime_status !== undefined) {
    conditions.push(`AND d.runtime_status = ${push(filters.runtime_status)}`);
  }
  if (filters.tag !== undefined) {
    conditions.push(`AND ${push(filters.tag)} = ANY(a.tags)`);
  }
  if (filters.keyword !== undefined) {
    const placeholder = push(`%${filters.keyword}%`);
    conditions.push(`AND (a.name ILIKE ${placeholder} OR a.display_name ILIKE ${placeholder})`);
  }
  if (filters.status !== undefined) {
    conditions.push(`AND a.status = ${push(filters.status)}`);
  }
  return conditions.join("\n           ");
}

export class PostgresAgentCatalogRepository implements AgentCatalogRepository {
  constructor(private readonly pool: Pool) {}

  async listProjectAgents(
    ctx: RequestContext,
    filters: AgentListFilters,
    page: number,
    pageSize: number,
  ): Promise<AgentListPage> {
    return this.tenantQuery(ctx, async (client) => {
      const params: unknown[] = [ctx.tenant_id, ctx.project_id];
      const conditions = buildFilters(filters, params);
      const offset = (page - 1) * pageSize;
      params.push(pageSize, offset);
      // 分页参数是**最后两个**：page_size 与 offset。
      // 占位符编号必须**紧贴**它们（`params.length - 1` / `params.length`）——
      // 写成 `params.length` / `params.length + 1` 会整体后移一位，
      // 于是 SQL 引用了一个不存在的参数位，PostgreSQL 直接报
      // `could not determine data type of parameter $N`，
      // 列表端点 100% 报 500（TC-AGENT-REPO-11 守着这条）。
      const limitPlaceholder = `$${params.length - 1}`;
      const offsetPlaceholder = `$${params.length}`;

      const rows = await client.query<AgentListRowShape>(
        `SELECT ${AGENT_COLUMNS},
                d.id AS deployment_id, d.version_id, v.version, d.environment_id,
                d.runtime_status, d.weight,
                m.calls, m.errors, m.p99_latency_ms,
                hb.last_heartbeat_at
           FROM agent_deployments d
           JOIN agents a
             ON a.id = d.agent_id AND a.tenant_id = d.tenant_id
           JOIN agent_versions v
             ON v.id = d.version_id AND v.tenant_id = d.tenant_id
           LEFT JOIN LATERAL (
                 SELECT count(*) AS calls,
                        count(*) FILTER (WHERE cr.result <> 'success') AS errors,
                        percentile_cont(0.99) WITHIN GROUP (ORDER BY cr.duration_ms) AS p99_latency_ms
                   FROM call_records cr
                  WHERE cr.tenant_id = d.tenant_id
                    AND cr.deployment_id = d.id
                    AND cr.call_kind <> 'debug'
                    AND cr.started_at >= now() - interval '5 minutes'
               ) m ON true
           LEFT JOIN LATERAL (
                 SELECT max(i.last_heartbeat_at) AS last_heartbeat_at
                   FROM agent_instances i
                  WHERE i.tenant_id = d.tenant_id
                    AND i.deployment_id = d.id
               ) hb ON true
          WHERE d.tenant_id = $1
            AND d.project_id = $2
            AND d.status <> 'deleted'
            AND a.deleted_at IS NULL
            AND a.status <> 'deleted'
            ${conditions}
          ORDER BY d.created_at DESC, d.id DESC
          LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
        params,
      );

      const count = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM agent_deployments d
           JOIN agents a
             ON a.id = d.agent_id AND a.tenant_id = d.tenant_id
          WHERE d.tenant_id = $1
            AND d.project_id = $2
            AND d.status <> 'deleted'
            AND a.deleted_at IS NULL
            AND a.status <> 'deleted'
            ${conditions}`,
        params.slice(0, params.length - 2),
      );

      return {
        items: rows.rows.map(toListRow),
        total: Number(count.rows[0]?.total ?? "0"),
      };
    });
  }

  async findAgent(ctx: RequestContext, agentId: string): Promise<AgentCatalogRecord | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<AgentRow>(
        `SELECT ${AGENT_COLUMNS}
           FROM agents a
          WHERE a.tenant_id = $1
            AND a.id = $2
          LIMIT 1`,
        [ctx.tenant_id, agentId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toCatalogRecord(row);
    });
  }

  async findAgentDetail(ctx: RequestContext, agentId: string): Promise<AgentDetailRecord | null> {
    return this.tenantQuery(ctx, async (client) => {
      const agentResult = await client.query<AgentRow>(
        `SELECT ${AGENT_COLUMNS}
           FROM agents a
          WHERE a.tenant_id = $1
            AND a.id = $2
          LIMIT 1`,
        [ctx.tenant_id, agentId],
      );
      const agentRow = agentResult.rows[0];
      if (agentRow === undefined) {
        return null;
      }
      const agent = toCatalogRecord(agentRow);

      // 本项目下的部署绑定（最近一条）。
      const deploymentResult = await client.query<DeploymentRow>(
        `SELECT d.id, d.version_id, v.version, d.environment_id,
                d.runtime_status, d.weight, v.manifest
           FROM agent_deployments d
           JOIN agent_versions v
             ON v.id = d.version_id AND v.tenant_id = d.tenant_id
          WHERE d.tenant_id = $1
            AND d.project_id = $2
            AND d.agent_id = $3
            AND d.status <> 'deleted'
          ORDER BY d.created_at DESC, d.id DESC
          LIMIT 1`,
        [ctx.tenant_id, ctx.project_id, agentId],
      );
      const deploymentRow = deploymentResult.rows[0];
      const deployment: AgentDeploymentRef | undefined =
        deploymentRow === undefined
          ? undefined
          : {
              deployment_id: deploymentRow.id,
              version_id: deploymentRow.version_id,
              version: deploymentRow.version,
              environment_id: deploymentRow.environment_id,
              runtime_status: toRuntimeStatus(deploymentRow.runtime_status),
              weight: deploymentRow.weight,
            };

      // 能力派生索引（真源永远是 Manifest，这里只是读出来给控制台）。
      const capabilityResult = await client.query<CapabilityRow>(
        `SELECT id, name, description, input_schema, output_schema,
                supports_stream, supports_async, dangerous, tags
           FROM capabilities
          WHERE tenant_id = $1
            AND agent_version_id = $2
          ORDER BY name ASC`,
        [ctx.tenant_id, deploymentRow?.version_id ?? ""],
      );

      const versionResult = await client.query<{
        id: string;
        agent_id: string;
        version: string;
        status: string;
        manifest_hash: string;
        changelog: string | null;
        deprecate_after: string | null;
        retire_after: string | null;
        created_at: Date | string;
      }>(
        `SELECT ${VERSION_COLUMNS}
           FROM agent_versions
          WHERE tenant_id = $1
            AND agent_id = $2
          ORDER BY created_at DESC, id DESC`,
        [ctx.tenant_id, agentId],
      );

      // 凭证概览：**只有计数与到期时刻**，没有明文、没有密文、没有哈希。
      const credentialResult = await client.query<{
        inbound_count: string;
        outbound_count: string;
        expiring_at: Date | string | null;
      }>(
        `SELECT
            (SELECT count(*)
               FROM agent_credentials_inbound ci
              WHERE ci.tenant_id = $1
                AND ci.agent_id = $2
                AND ci.status = 'active') AS inbound_count,
            (SELECT count(*)
               FROM agent_credentials_outbound co
              WHERE co.tenant_id = $1
                AND co.agent_id = $2
                AND co.status = 'active') AS outbound_count,
            (SELECT min(e.expires_at)
               FROM (
                     SELECT ci.expires_at
                       FROM agent_credentials_inbound ci
                      WHERE ci.tenant_id = $1
                        AND ci.agent_id = $2
                        AND ci.status = 'active'
                        AND ci.expires_at IS NOT NULL
                     UNION ALL
                     SELECT co.expires_at
                       FROM agent_credentials_outbound co
                      WHERE co.tenant_id = $1
                        AND co.agent_id = $2
                        AND co.status = 'active'
                        AND co.expires_at IS NOT NULL
                    ) e) AS expiring_at`,
        [ctx.tenant_id, agentId],
      );
      const credentialRow = credentialResult.rows[0];
      const credential_status: AgentCredentialStatus = {
        inbound_count: Number(credentialRow?.inbound_count ?? "0"),
        outbound_count: Number(credentialRow?.outbound_count ?? "0"),
        expiring_at: toIsoOrUndefined(credentialRow?.expiring_at ?? null),
      };

      const dependencyResult = await client.query<DependencyRow>(
        `SELECT source_agent_id, source_capability, target_agent_id, target_capability,
                kind, source
           FROM agent_dependencies
          WHERE tenant_id = $1
            AND (source_agent_id = $2 OR target_agent_id = $2)
          ORDER BY kind ASC, source_agent_id ASC`,
        [ctx.tenant_id, agentId],
      );
      const dependencies: AgentDependencyRow[] = dependencyResult.rows.map((row) => ({
        source_agent_id: row.source_agent_id,
        source_capability: row.source_capability ?? undefined,
        target_agent_id: row.target_agent_id,
        target_capability: row.target_capability ?? undefined,
        kind: toDependencyKind(row.kind),
        source: toDependencySource(row.source),
      }));

      return {
        agent,
        deployment,
        capabilities: capabilityResult.rows.map(toCapability),
        versions: versionResult.rows.map(toVersionSummary),
        endpoints: toEndpoints(deploymentRow?.manifest),
        credential_status,
        dependencies,
      };
    });
  }

  async updateAgentFields(
    ctx: RequestContext,
    agentId: string,
    patch: AgentFieldPatch,
  ): Promise<void> {
    const params: unknown[] = [ctx.tenant_id, agentId];
    const assignments: string[] = [];
    for (const [field, column] of Object.entries(UPDATABLE_COLUMNS)) {
      const value = (patch as Record<string, unknown>)[field];
      if (value === undefined) {
        continue;
      }
      params.push(value);
      assignments.push(`${column} = $${params.length}`);
    }
    if (assignments.length === 0) {
      return;
    }
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `UPDATE agents
            SET ${assignments.join(", ")},
                updated_at = now()
          WHERE tenant_id = $1
            AND id = $2
            AND deleted_at IS NULL`,
        params,
      );
    });
  }

  async softDeleteAgent(
    ctx: RequestContext,
    agentId: string,
  ): Promise<{ readonly deprecated_deployments: number }> {
    return this.tenantQuery(ctx, async (client) => {
      await client.query(
        `UPDATE agents
            SET status = 'deleted',
                deleted_at = now(),
                updated_at = now()
          WHERE tenant_id = $1
            AND id = $2
            AND status <> 'deleted'`,
        [ctx.tenant_id, agentId],
      );
      // 部署绑定一并转 `deprecated`：目录对象没了，路由单元不能还挂在那儿。
      const deployments = await client.query(
        `UPDATE agent_deployments
            SET status = 'deprecated',
                updated_at = now()
          WHERE tenant_id = $1
            AND agent_id = $2
            AND status NOT IN ('deleted', 'deprecated')`,
        [ctx.tenant_id, agentId],
      );
      return { deprecated_deployments: deployments.rowCount ?? 0 };
    });
  }

  async findVersionByVersion(
    ctx: RequestContext,
    agentId: string,
    version: string,
  ): Promise<ExistingVersion | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{
        id: string;
        version: string;
        manifest_hash: string;
        status: string;
        created_at: Date | string;
      }>(
        `SELECT id, version, manifest_hash, status, created_at
           FROM agent_versions
          WHERE tenant_id = $1
            AND agent_id = $2
            AND version = $3
          LIMIT 1`,
        [ctx.tenant_id, agentId, version],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return {
        version_id: row.id,
        version: row.version,
        manifest_hash: row.manifest_hash,
        status: row.status,
        created_at: toIso(row.created_at),
      };
    });
  }

  async findActiveVersions(
    ctx: RequestContext,
    agentId: string,
  ): Promise<readonly ActiveVersionSnapshot[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{
        id: string;
        version: string;
        manifest: Record<string, unknown>;
        manifest_hash: string;
        created_at: Date | string;
      }>(
        `SELECT id, version, manifest, manifest_hash, created_at
           FROM agent_versions
          WHERE tenant_id = $1
            AND agent_id = $2
            AND status = 'active'
          ORDER BY created_at DESC, id DESC`,
        [ctx.tenant_id, agentId],
      );
      return result.rows.map((row) => ({
        version_id: row.id,
        version: row.version,
        manifest: row.manifest,
        manifest_hash: row.manifest_hash,
        created_at: toIso(row.created_at),
      }));
    });
  }

  async persistVersion(
    ctx: RequestContext,
    input: PersistVersionInput,
  ): Promise<PersistVersionResult> {
    return this.tenantQuery(ctx, async (client) => {
      // ① 版本行（Manifest 是唯一真源，C-49）
      const versionResult = await client.query<{ created_at: Date | string }>(
        `INSERT INTO agent_versions
           (id, tenant_id, agent_id, version, manifest, manifest_hash, status,
            deprecate_after, retire_after, created_by)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'active', $7, $8, $9)
         RETURNING created_at`,
        [
          input.version_id,
          ctx.tenant_id,
          input.agent_id,
          input.version,
          JSON.stringify(input.manifest),
          input.manifest_hash,
          input.deprecate_after ?? null,
          input.retire_after ?? null,
          input.created_by,
        ],
      );

      // ② 能力派生索引（与版本同事务重建，可从 Manifest 恢复）
      for (const capability of input.capabilities) {
        await client.query(
          `INSERT INTO capabilities
             (id, tenant_id, agent_version_id, name, description, input_schema,
              output_schema, supports_stream, supports_async, dangerous, tags)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11)`,
          [
            capability.capability_id,
            ctx.tenant_id,
            input.version_id,
            capability.name,
            capability.description ?? null,
            JSON.stringify(capability.input_schema),
            JSON.stringify(capability.output_schema),
            capability.supports_stream,
            capability.supports_async,
            capability.dangerous,
            capability.tags,
          ],
        );
      }

      // ③ 旧版本废弃（只有破坏性变更才会带这批 id）
      const deprecated: string[] = [];
      if (input.deprecate_version_ids.length > 0) {
        const updated = await client.query<{ id: string }>(
          `UPDATE agent_versions
              SET status = 'deprecated',
                  updated_at = now()
            WHERE tenant_id = $1
              AND id = ANY($2::text[])
              AND status = 'active'
            RETURNING id`,
          [ctx.tenant_id, input.deprecate_version_ids],
        );
        for (const row of updated.rows) {
          deprecated.push(row.id);
        }
      }

      // ④ 当前推荐版本（C-31）
      await client.query(
        `UPDATE agents
            SET latest_active_version_id = $3,
                updated_at = now()
          WHERE tenant_id = $1
            AND id = $2`,
        [ctx.tenant_id, input.agent_id, input.version_id],
      );

      // ⑤ 审计（与版本记录同一事务，version-compat §8.4）
      for (const audit of input.audits) {
        if (
          audit.action === "agent_version.deprecate" &&
          !deprecated.includes(audit.resource_id ?? "")
        ) {
          // 目标版本实际上没有发生迁移 → 不写这条废弃审计。
          continue;
        }
        await this.insertAudit(
          client,
          ctx,
          audit.action,
          audit.resource_type,
          audit.resource_id,
          audit.detail,
        );
      }

      const createdAt = versionResult.rows[0]?.created_at;
      return {
        version_id: input.version_id,
        created_at: createdAt === undefined ? new Date().toISOString() : toIso(createdAt),
        deprecated_version_ids: deprecated,
      };
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }

  /** 写一条审计事件（详情写入前先脱敏）。 */
  private async insertAudit(
    client: PoolClient,
    ctx: RequestContext,
    action: string,
    resourceType: string,
    resourceId: string | undefined,
    detail: Record<string, unknown>,
  ): Promise<void> {
    await client.query(
      `INSERT INTO audit_events
         (id, tenant_id, project_id, actor_id, actor_type, action,
          resource_type, resource_id, trace_id, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
      [
        newId("audit"),
        ctx.tenant_id,
        ctx.project_id,
        ctx.subject,
        toStoredActorType(ctx.principal_type),
        action,
        resourceType,
        resourceId ?? null,
        ctx.trace_id,
        JSON.stringify(sanitizeAuditDetail(detail)),
      ],
    );
  }
}

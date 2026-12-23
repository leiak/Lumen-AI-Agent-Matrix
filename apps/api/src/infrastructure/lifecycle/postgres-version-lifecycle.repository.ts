/**
 * 版本生命周期的 PostgreSQL 实现。
 *
 * **强制约束**（与注册链路一致，违反任意一条都会被门禁或评审打回）：
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56：RLS 是兜底，不是应用层校验）；
 *   ② 禁止 `SELECT *`（ES-54）：列变更必须是一次显式改动；
 *   ③ **每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行**；
 *   ④ 唯一约束冲突必须翻译成平台错误码，**不得**把 PG 原始错误抛给接口层。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type { CapabilityProjection } from "../../application/registration/registration.repository";
import type {
  VersionDetail,
  VersionLifecycleRepository,
  VersionPage,
  VersionSummary,
} from "../../application/lifecycle/version-lifecycle.repository";
import type { VersionStatus } from "../../domain/lifecycle/version-lifecycle";

/** `agent_versions` 的行形状。 */
interface VersionRow {
  readonly id: string;
  readonly agent_id: string;
  readonly version: string;
  readonly status: string;
  readonly manifest_hash: string;
  readonly changelog: string | null;
  readonly deprecate_after: string | null;
  readonly retire_after: string | null;
  readonly created_at: Date | string;
}

/**
 * `agent_versions` 的显式列清单（ES-54：禁止 `SELECT *`）。
 *
 * 两个日期列用 `to_char(…, 'YYYY-MM-DD')` 取：node-postgres 默认把 `DATE`
 * 解析成**本地时区**午夜的对象，转成字符串时会偏一天——而生命周期判定
 * 是**按日历日**做的，偏一天就是错一天。
 */
const VERSION_COLUMNS = `id, agent_id, version, status, manifest_hash, changelog,
                           to_char(deprecate_after, 'YYYY-MM-DD') AS deprecate_after,
                           to_char(retire_after, 'YYYY-MM-DD') AS retire_after,
                           created_at`;

/** 把 `TIMESTAMPTZ` 归一成 ISO 字符串。 */
function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

/** 把数据库里的 `DATE` 归一成 `YYYY-MM-DD`。 */
function toDateString(value: string | null): string | undefined {
  if (value === null) {
    return undefined;
  }
  return value.slice(0, 10);
}

/** 把数据库里的状态字符串收敛成状态机的三个状态。 */
function toStatus(value: string): VersionStatus {
  if (value === "deprecated" || value === "retired") {
    return value;
  }
  return "active";
}

export class PostgresVersionLifecycleRepository implements VersionLifecycleRepository {
  constructor(private readonly pool: Pool) {}

  async agentExists(ctx: RequestContext, agentId: string): Promise<boolean> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string }>(
        `SELECT id
           FROM agents
          WHERE tenant_id = $1
            AND id = $2
            AND deleted_at IS NULL
          LIMIT 1`,
        [ctx.tenant_id, agentId],
      );
      return result.rows.length > 0;
    });
  }

  async listVersions(
    ctx: RequestContext,
    agentId: string,
    page: number,
    pageSize: number,
  ): Promise<VersionPage> {
    return this.tenantQuery(ctx, async (client) => {
      const offset = (page - 1) * pageSize;
      const rows = await client.query<VersionRow>(
        `SELECT ${VERSION_COLUMNS}
           FROM agent_versions
          WHERE tenant_id = $1
            AND agent_id = $2
          ORDER BY created_at DESC, id DESC
          LIMIT $3 OFFSET $4`,
        [ctx.tenant_id, agentId, pageSize, offset],
      );
      const count = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM agent_versions
          WHERE tenant_id = $1
            AND agent_id = $2`,
        [ctx.tenant_id, agentId],
      );
      const total = Number(count.rows[0]?.total ?? "0");
      return { items: rows.rows.map(toSummary), total };
    });
  }

  async findVersion(
    ctx: RequestContext,
    agentId: string,
    versionId: string,
  ): Promise<VersionSummary | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<VersionRow>(
        `SELECT ${VERSION_COLUMNS}
           FROM agent_versions
          WHERE tenant_id = $1
            AND agent_id = $2
            AND id = $3
          LIMIT 1`,
        [ctx.tenant_id, agentId, versionId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toSummary(row);
    });
  }

  async findVersionDetail(
    ctx: RequestContext,
    agentId: string,
    versionId: string,
  ): Promise<VersionDetail | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<VersionRow & { manifest: Record<string, unknown> }>(
        `SELECT ${VERSION_COLUMNS}, manifest
           FROM agent_versions
          WHERE tenant_id = $1
            AND agent_id = $2
            AND id = $3
          LIMIT 1`,
        [ctx.tenant_id, agentId, versionId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }

      // 能力是**派生索引**（C-49）：真源永远是 `agent_versions.manifest`，
      // 这里读出来只是为了把详情一次返回给控制台。
      const capabilityResult = await client.query<{
        id: string;
        name: string;
        description: string | null;
        input_schema: Record<string, unknown>;
        output_schema: Record<string, unknown>;
        supports_stream: boolean;
        supports_async: boolean;
        dangerous: boolean;
        tags: string[];
      }>(
        `SELECT id, name, description, input_schema, output_schema,
                supports_stream, supports_async, dangerous, tags
           FROM capabilities
          WHERE tenant_id = $1
            AND agent_version_id = $2
          ORDER BY name ASC`,
        [ctx.tenant_id, versionId],
      );

      const capabilities: CapabilityProjection[] = capabilityResult.rows.map((capability) => ({
        capability_id: capability.id,
        name: capability.name,
        description: capability.description ?? undefined,
        input_schema: capability.input_schema,
        output_schema: capability.output_schema,
        supports_stream: capability.supports_stream,
        supports_async: capability.supports_async,
        dangerous: capability.dangerous,
        tags: capability.tags ?? [],
      }));

      return { ...toSummary(row), manifest: row.manifest, capabilities };
    });
  }

  async hasEnabledDeployment(ctx: RequestContext, versionId: string): Promise<boolean> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string }>(
        `SELECT id
           FROM agent_deployments
          WHERE tenant_id = $1
            AND version_id = $2
            AND status = 'enabled'
          LIMIT 1`,
        [ctx.tenant_id, versionId],
      );
      return result.rows.length > 0;
    });
  }

  async updateVersionStatus(
    ctx: RequestContext,
    versionId: string,
    status: VersionStatus,
  ): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `UPDATE agent_versions
            SET status = $3,
                updated_at = now()
          WHERE tenant_id = $1
            AND id = $2`,
        [ctx.tenant_id, versionId, status],
      );
    });
  }

  async hasRetireBlockedAudit(ctx: RequestContext, versionId: string): Promise<boolean> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string }>(
        `SELECT id
           FROM audit_events
          WHERE tenant_id = $1
            AND action = 'agent_version.retire'
            AND resource_id = $2
            AND detail ->> 'outcome' = 'blocked'
          LIMIT 1`,
        [ctx.tenant_id, versionId],
      );
      return result.rows.length > 0;
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

/** 行 → 版本概要。 */
function toSummary(row: VersionRow): VersionSummary {
  return {
    version_id: row.id,
    agent_id: row.agent_id,
    version: row.version,
    status: toStatus(row.status),
    manifest_hash: row.manifest_hash,
    changelog: row.changelog ?? undefined,
    deprecate_after: toDateString(row.deprecate_after),
    retire_after: toDateString(row.retire_after),
    created_at: toIso(row.created_at),
  };
}

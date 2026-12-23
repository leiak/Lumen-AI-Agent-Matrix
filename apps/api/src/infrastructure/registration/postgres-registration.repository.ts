/**
 * 注册链路的 PostgreSQL 实现。
 *
 * **强制约束**（违反任意一条都会被门禁或评审打回）：
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56：RLS 是兜底，不是应用层校验）；
 *   ② 禁止 `SELECT *`（ES-54）：列变更必须是一次显式改动；
 *   ③ **每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行**；
 *   ④ 唯一约束冲突必须翻译成平台错误码，**不得**把 PG 原始错误抛给接口层。
 *
 * ## 为什么读操作也必须开事务
 *
 * DDL 给每张业务表都开了 `FORCE ROW LEVEL SECURITY`，策略是
 * `tenant_id = current_setting('app.tenant_id', true)`。第二个参数 `true` 表示
 * "未设置时返回 NULL 而不是抛错"——于是**未设置租户上下文时策略不匹配任何行，
 * 查询静默返回空集**（fail-closed）。
 *
 * 也就是说：漏了 `set_config` 的查询不会报错，而是"永远查不到东西"。
 * 这比报错难查得多，所以本文件**所有**读写都走 `withTenantTransaction`。
 *
 * ## 为什么必须翻译唯一冲突
 *
 * 并发注册时两个请求可能同时通过"有没有同名 agent"的读检查，
 * 最终由数据库唯一索引兜底。此时若把 `23505` 直接抛出去，
 * 客户端拿到的是 500 而不是 `20005`——并发场景下契约就破了。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AgentDirectoryEntry,
  DependencyTarget,
  DeploymentStatus,
  EnvironmentRecord,
  PersistRegistrationInput,
  PersistRegistrationResult,
  RegistrationRepository,
  VersionDeployment,
  VersionRecord,
} from "../../application/registration/registration.repository";

/** PostgreSQL 唯一约束冲突。 */
const PG_UNIQUE_VIOLATION = "23505";

/** 判断一个错误是不是唯一约束冲突。 */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === PG_UNIQUE_VIOLATION
  );
}

export class PostgresRegistrationRepository implements RegistrationRepository {
  constructor(private readonly pool: Pool) {}

  /** 按 `(tenant_id, lower(name))` 查目录条目。 */
  async findAgentByName(ctx: RequestContext, name: string): Promise<AgentDirectoryEntry | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string; name: string }>(
        `SELECT id, name
           FROM agents
          WHERE tenant_id = $1
            AND lower(name) = lower($2)
            AND deleted_at IS NULL
          LIMIT 1`,
        [ctx.tenant_id, name],
      );
      const row = result.rows[0];
      return row === undefined ? null : { agent_id: row.id, name: row.name };
    });
  }

  /** 该 agent 是否已经部署在本项目里。 */
  async isDeployedInProject(ctx: RequestContext, agentId: string): Promise<boolean> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string }>(
        `SELECT id
           FROM agent_deployments
          WHERE tenant_id = $1
            AND project_id = $2
            AND agent_id = $3
            AND status <> 'deleted'
          LIMIT 1`,
        [ctx.tenant_id, ctx.project_id, agentId],
      );
      return result.rows.length > 0;
    });
  }

  /** 查租户内该 agent 的同版本号记录（含本项目下的部署绑定）。 */
  async findVersion(
    ctx: RequestContext,
    agentId: string,
    version: string,
  ): Promise<VersionRecord | null> {
    return this.tenantQuery(ctx, async (client) => {
      const versionResult = await client.query<{
        id: string;
        version: string;
        manifest_hash: string;
      }>(
        `SELECT id, version, manifest_hash
           FROM agent_versions
          WHERE tenant_id = $1
            AND agent_id = $2
            AND version = $3
          LIMIT 1`,
        [ctx.tenant_id, agentId, version],
      );
      const versionRow = versionResult.rows[0];
      if (versionRow === undefined) {
        return null;
      }

      const deploymentResult = await client.query<{
        deployment_id: string;
        environment_id: string;
        instance_id: string | null;
      }>(
        `SELECT d.id AS deployment_id,
                d.environment_id,
                (SELECT i.id
                   FROM agent_instances i
                  WHERE i.tenant_id = d.tenant_id
                    AND i.deployment_id = d.id
                  ORDER BY i.created_at ASC
                  LIMIT 1) AS instance_id
           FROM agent_deployments d
          WHERE d.tenant_id = $1
            AND d.project_id = $2
            AND d.version_id = $3
            AND d.status <> 'deleted'`,
        [ctx.tenant_id, ctx.project_id, versionRow.id],
      );

      const deployments: VersionDeployment[] = deploymentResult.rows.map((row) => ({
        deployment_id: row.deployment_id,
        environment_id: row.environment_id,
        instance_id: row.instance_id ?? undefined,
      }));

      return {
        version_id: versionRow.id,
        version: versionRow.version,
        manifest_hash: versionRow.manifest_hash,
        deployments,
      };
    });
  }

  /** 按 `(project_id, name)` 查环境。 */
  async findEnvironmentByName(
    ctx: RequestContext,
    name: string,
  ): Promise<EnvironmentRecord | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string; name: string }>(
        `SELECT id, name
           FROM environments
          WHERE tenant_id = $1
            AND project_id = $2
            AND name = $3
          LIMIT 1`,
        [ctx.tenant_id, ctx.project_id, name],
      );
      const row = result.rows[0];
      return row === undefined ? null : { environment_id: row.id, name: row.name };
    });
  }

  /** 查依赖目标及其已声明的能力。 */
  async findDependencyTarget(ctx: RequestContext, name: string): Promise<DependencyTarget | null> {
    return this.tenantQuery(ctx, async (client) => {
      const agentResult = await client.query<{ id: string }>(
        `SELECT id
           FROM agents
          WHERE tenant_id = $1
            AND lower(name) = lower($2)
            AND deleted_at IS NULL
          LIMIT 1`,
        [ctx.tenant_id, name],
      );
      const agentRow = agentResult.rows[0];
      if (agentRow === undefined) {
        return null;
      }

      const capabilityResult = await client.query<{ name: string }>(
        `SELECT DISTINCT c.name
           FROM capabilities c
           JOIN agent_versions v
             ON v.id = c.agent_version_id
            AND v.tenant_id = c.tenant_id
          WHERE c.tenant_id = $1
            AND v.agent_id = $2`,
        [ctx.tenant_id, agentRow.id],
      );

      return {
        agent_id: agentRow.id,
        capabilities: capabilityResult.rows.map((row) => row.name),
      };
    });
  }

  /** 单事务落库。 */
  async persistRegistration(
    ctx: RequestContext,
    input: PersistRegistrationInput,
  ): Promise<PersistRegistrationResult> {
    return this.tenantQuery(ctx, async (client) => {
      const agentId = await this.insertAgent(client, ctx, input);
      const versionId = await this.insertVersion(client, ctx, input, agentId);
      await this.insertCapabilities(client, ctx, input, versionId);
      const environmentId = await this.upsertEnvironment(client, ctx, input);
      await this.insertDeployment(client, ctx, input, agentId, versionId, environmentId);
      await this.insertDependencies(client, ctx, input, agentId);
      await this.insertCredential(client, ctx, input, agentId);
      await this.linkLatestVersion(client, ctx, agentId, versionId);

      return {
        agent_id: agentId,
        version_id: versionId,
        deployment_id: input.deployment.deployment_id,
        environment_id: environmentId,
      };
    });
  }

  /** 修改部署的期望态。 */
  async setDeploymentStatus(
    ctx: RequestContext,
    deploymentId: string,
    status: DeploymentStatus,
  ): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `UPDATE agent_deployments
            SET status = $3,
                updated_at = now()
          WHERE tenant_id = $1
            AND id = $2`,
        [ctx.tenant_id, deploymentId, status],
      );
    });
  }

  /** 登记实例。 */
  async registerInstance(
    ctx: RequestContext,
    deploymentId: string,
    instanceId: string,
    runtime: Record<string, unknown>,
  ): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      // `manually_offlined` 是**人工下线状态位**（C-84）：它属于"这个 agent 被人工下线了"
      // 这件事，而不是"这一个副本被人工下线了"。所以新登记的实例必须**继承**同 agent
      // 既有实例的标记——否则人工下线之后新起的副本会带着 `unknown` 观测态重新上线，
      // 人工下线的语义就漏了（TC-HEALTH-REPO-7）。
      const result = await client.query<{ id: string }>(
        `INSERT INTO agent_instances
           (id, tenant_id, agent_id, deployment_id, runtime, health_status, manually_offlined)
         SELECT $1, $2, d.agent_id, d.id, $4::jsonb, 'unknown',
                COALESCE((
                  SELECT i2.manually_offlined
                    FROM agent_instances i2
                   WHERE i2.tenant_id = $2
                     AND i2.agent_id = d.agent_id
                   ORDER BY i2.created_at DESC, i2.id DESC
                   LIMIT 1
                ), false)
           FROM agent_deployments d
          WHERE d.tenant_id = $2
            AND d.id = $3
        RETURNING id`,
        [instanceId, ctx.tenant_id, deploymentId, JSON.stringify(runtime)],
      );
      if (result.rows.length === 0) {
        // 部署行不存在 = 内部状态不一致（用例刚建好部署就调这里）。
        // 静默返回会让"实例已登记"变成假象，因此必须抛错。
        throw new Error(`部署 ${deploymentId} 不存在，无法登记实例。`);
      }
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }

  /** 插入目录条目（`create_agent = false` 时复用既有条目）。 */
  private async insertAgent(
    client: PoolClient,
    ctx: RequestContext,
    input: PersistRegistrationInput,
  ): Promise<string> {
    if (!input.create_agent) {
      return input.agent.agent_id;
    }
    try {
      await client.query(
        `INSERT INTO agents
           (id, tenant_id, name, display_name, type, vendor, description, tags,
            owner_team, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active', $10)`,
        [
          input.agent.agent_id,
          ctx.tenant_id,
          input.agent.name,
          input.agent.display_name,
          input.agent.type,
          input.agent.vendor ?? null,
          input.agent.description === "" ? null : input.agent.description,
          input.agent.tags,
          input.agent.owner_team ?? null,
          ctx.subject,
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        // uq_agents_tenant_name：同租户重名 → 20005（C-06）。
        throw new PlatformError(ERROR_CODES.AGENT_NAME_CONFLICT, "智能体名称冲突", {
          name: input.agent.name,
        });
      }
      throw error;
    }
    return input.agent.agent_id;
  }

  /** 插入版本行；已存在同 hash 时复用。 */
  private async insertVersion(
    client: PoolClient,
    ctx: RequestContext,
    input: PersistRegistrationInput,
    agentId: string,
  ): Promise<string> {
    if (input.version.reuse_version) {
      const existing = await client.query<{ id: string; manifest_hash: string }>(
        `SELECT id, manifest_hash
           FROM agent_versions
          WHERE tenant_id = $1
            AND agent_id = $2
            AND version = $3
          FOR UPDATE`,
        [ctx.tenant_id, agentId, input.version.version],
      );
      const row = existing.rows[0];
      if (row === undefined) {
        throw new PlatformError(ERROR_CODES.AGENT_VERSION_EXISTS, "智能体版本已存在", {
          agent_id: agentId,
          version: input.version.version,
        });
      }
      if (row.manifest_hash !== input.version.manifest_hash) {
        throw new PlatformError(ERROR_CODES.AGENT_VERSION_EXISTS, "智能体版本已存在", {
          agent_id: agentId,
          version: input.version.version,
          manifest_hash: input.version.manifest_hash,
        });
      }
      return row.id;
    }

    try {
      await client.query(
        `INSERT INTO agent_versions
           (id, tenant_id, agent_id, version, manifest, manifest_hash, status,
            deprecate_after, retire_after, created_by)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'active', $7::date, $8::date, $9)`,
        [
          input.version.version_id,
          ctx.tenant_id,
          agentId,
          input.version.version,
          JSON.stringify(input.version.manifest),
          input.version.manifest_hash,
          input.version.deprecate_after ?? null,
          input.version.retire_after ?? null,
          ctx.subject,
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        // uq_agent_versions：同 agent 同版本号已存在 → 20002（C-16）。
        throw new PlatformError(ERROR_CODES.AGENT_VERSION_EXISTS, "智能体版本已存在", {
          agent_id: agentId,
          version: input.version.version,
        });
      }
      throw error;
    }
    return input.version.version_id;
  }

  /** 重建能力派生索引（C-49：与版本同事务）。 */
  private async insertCapabilities(
    client: PoolClient,
    ctx: RequestContext,
    input: PersistRegistrationInput,
    versionId: string,
  ): Promise<void> {
    if (input.version.reuse_version) {
      return;
    }
    for (const capability of input.capabilities) {
      await client.query(
        `INSERT INTO capabilities
           (id, tenant_id, agent_version_id, name, description, input_schema, output_schema,
            supports_stream, supports_async, dangerous, tags)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11)`,
        [
          capability.capability_id,
          ctx.tenant_id,
          versionId,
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
  }

  /** 环境 upsert（C-07：按 `(project_id, name)` 解析为 id）。 */
  private async upsertEnvironment(
    client: PoolClient,
    ctx: RequestContext,
    input: PersistRegistrationInput,
  ): Promise<string> {
    const result = await client.query<{ id: string }>(
      `INSERT INTO environments (id, tenant_id, project_id, name)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (project_id, name)
       DO UPDATE SET updated_at = now()
       RETURNING id`,
      [input.environment.environment_id, ctx.tenant_id, ctx.project_id, input.environment.name],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error("环境 upsert 未返回 id：environments 的 ON CONFLICT 目标不匹配。");
    }
    return row.id;
  }

  /** 插入部署绑定（期望态初始为 `draft`）。 */
  private async insertDeployment(
    client: PoolClient,
    ctx: RequestContext,
    input: PersistRegistrationInput,
    agentId: string,
    versionId: string,
    environmentId: string,
  ): Promise<void> {
    try {
      await client.query(
        `INSERT INTO agent_deployments
           (id, tenant_id, project_id, environment_id, agent_id, version_id, status,
            runtime_status, weight, display_name_override, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, 'draft', 'unknown', 100, $7, $8)`,
        [
          input.deployment.deployment_id,
          ctx.tenant_id,
          ctx.project_id,
          environmentId,
          agentId,
          versionId,
          input.deployment.display_name_override ?? null,
          ctx.subject,
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        // uq_agent_deployments_active：同 (租户, 项目, 环境, 智能体, 版本) 已有部署。
        throw new PlatformError(ERROR_CODES.CONFLICT, "资源冲突", {
          agent_id: agentId,
          version_id: versionId,
        });
      }
      throw error;
    }
  }

  /**
   * 插入依赖边（`kind=business_dep`）。
   *
   * 唯一索引 `uq_agent_dependencies` 含可空列 `source_capability`，
   * 而 PostgreSQL 里 NULL 之间**互不相等**——因此当 `source_capability` 为 NULL 时，
   * 唯一约束永远不会触发。靠数据库去重在这里是无效的，
   * 所以去重放在**应用层**（见下面的 `seen`）。
   */
  private async insertDependencies(
    client: PoolClient,
    ctx: RequestContext,
    input: PersistRegistrationInput,
    agentId: string,
  ): Promise<void> {
    const seen = new Set<string>();
    for (const dependency of input.dependencies) {
      const dedupeKey = `${dependency.target_agent_id}|${dependency.target_capability}`;
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);
      await client.query(
        `INSERT INTO agent_dependencies
           (id, tenant_id, project_id, source_agent_id, source_capability,
            target_agent_id, target_capability, kind, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'business_dep', 'manifest')`,
        [
          dependency.dependency_id,
          ctx.tenant_id,
          ctx.project_id,
          agentId,
          dependency.source_capability ?? null,
          dependency.target_agent_id,
          dependency.target_capability,
        ],
      );
    }
  }

  /** 插入入向凭证（**只存哈希与前缀，不存明文**）。 */
  private async insertCredential(
    client: PoolClient,
    ctx: RequestContext,
    input: PersistRegistrationInput,
    agentId: string,
  ): Promise<void> {
    await client.query(
      `INSERT INTO agent_credentials_inbound
         (id, tenant_id, agent_id, type, key_hash, key_lookup, key_prefix,
          scope, status, expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'agent', 'active', $8, $9)`,
      [
        input.credential.credential_id,
        ctx.tenant_id,
        agentId,
        input.credential.type,
        input.credential.key_hash,
        input.credential.key_lookup,
        input.credential.key_prefix,
        input.credential.expires_at ?? null,
        ctx.subject,
      ],
    );
  }

  /** 把版本挂到目录条目的 `latest_active_version_id`。 */
  private async linkLatestVersion(
    client: PoolClient,
    ctx: RequestContext,
    agentId: string,
    versionId: string,
  ): Promise<void> {
    await client.query(
      `UPDATE agents
          SET latest_active_version_id = $3,
              updated_at = now()
        WHERE tenant_id = $1
          AND id = $2`,
      [ctx.tenant_id, agentId, versionId],
    );
  }
}

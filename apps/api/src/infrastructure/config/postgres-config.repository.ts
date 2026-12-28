/**
 * 智能体配置的 PostgreSQL 实现。
 *
 * **强制约束**（与注册链路一致）：
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56，跨表 JOIN 的**两侧**都带）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行。
 *
 * ## 一次写入 = 一个事务
 *
 * `applyDeploymentConfig` 在**同一个事务**里写三张表：
 * `agent_config_items` + `audit_events` + `event_outbox`。
 * ADR-0010 决策 1 与 A-03 都要求这件事原子完成——
 * 分开写就会出现"配置改了但没有审计"或"审计写了但配置没改"。
 *
 * ## 版本号为什么在事务里算
 *
 * `dedupe_key` 的第四段是作用域版本号，而 `event_outbox.dedupe_key` 全局唯一。
 * 如果"先读版本、再写配置、再拼幂等键"，两个并发写者会读到**同一个**版本号，
 * 拼出**同一个**幂等键，第二个写者撞唯一约束、整笔回滚。
 * 所以顺序是：写配置 → **在事务内**汇总版本 → 用它拼幂等键 → 写审计与事件。
 */

import type { Pool, PoolClient } from "pg";
import { TenantRepository, toIsoString } from "@agentvisor/db";
import { newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { sanitizeAuditDetail } from "../../application/audit/audit-sink";
import type {
  AgentConfigRepository,
  AgentDeploymentRef,
  ConfigItemRow,
  ConfigOutboxEvent,
  ConfigScope,
  ConfigScopeType,
  DeploymentConfigWrite,
  DeploymentConfigWriteResult,
} from "../../application/config/config.repository";
import { toStoredActorType } from "../audit/postgres-audit-sink";

/** `agent_config_items` 的显式列清单（ES-54）。 */
const CONFIG_ITEM_COLUMNS = `scope_type, scope_id, key, value_json, version, updated_at`;

/** `agent_deployments` 的显式列清单（ES-54）。 */
const DEPLOYMENT_COLUMNS = `id, project_id, environment_id`;

/**
 * 幂等键的分隔符。
 *
 * **必须是 `:`** —— A-27 规定的四段格式用的就是冒号，`apps/worker-alert`
 * 与智能体上报事件也一直用冒号。这里历史上用的是 `|`，属于实现与契约漂移，
 * 已在 **C-145** 统一为 `:`。
 */
const DEDUPE_SEPARATOR = ":";

/** `agent_config_items` 的一行。 */
interface ConfigItemDbRow {
  readonly scope_type: string;
  readonly scope_id: string;
  readonly key: string;
  readonly value_json: unknown;
  readonly version: number;
  readonly updated_at: Date | string;
}

/** `agent_deployments` 的一行。 */
interface DeploymentDbRow {
  readonly id: string;
  readonly project_id: string;
  readonly environment_id: string;
}

export class PostgresConfigRepository extends TenantRepository implements AgentConfigRepository {
  constructor(pool: Pool) {
    super(pool);
  }

  /**
   * 一次读回**全部层**的配置项。
   *
   * 用 `unnest` 把 `(scope_type, scope_id)` 对展开成一张临时表，
   * 而不是拼一串 `OR`——层数会随实例数增长，`OR` 拼法会让 SQL 长度随请求波动。
   */
  async listItems(
    ctx: RequestContext,
    scopes: readonly ConfigScope[],
  ): Promise<readonly ConfigItemRow[]> {
    if (scopes.length === 0) {
      return [];
    }
    const scopeTypes = scopes.map((scope) => scope.scope_type);
    const scopeIds = scopes.map((scope) => scope.scope_id);

    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<ConfigItemDbRow>(
        `SELECT ${CONFIG_ITEM_COLUMNS}
           FROM agent_config_items
          WHERE tenant_id = $1
            AND (scope_type, scope_id) IN (
                  SELECT s.scope_type, s.scope_id
                    FROM unnest($2::text[], $3::text[]) AS s(scope_type, scope_id)
                )
          ORDER BY scope_type, scope_id, key`,
        [ctx.tenant_id, scopeTypes, scopeIds],
      );
      return result.rows.map((row) => toConfigItem(row));
    });
  }

  /** 列出某智能体的部署（可按项目过滤）。 */
  async listAgentDeployments(
    ctx: RequestContext,
    agentId: string,
    projectId?: string,
  ): Promise<readonly AgentDeploymentRef[]> {
    const params: unknown[] = [ctx.tenant_id, agentId];
    let projectFilter = "";
    if (projectId !== undefined) {
      params.push(projectId);
      projectFilter = `AND project_id = $${params.length}`;
    }
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<DeploymentDbRow>(
        `SELECT ${DEPLOYMENT_COLUMNS}
           FROM agent_deployments
          WHERE tenant_id = $1
            AND agent_id = $2
            AND status <> 'deleted'
            ${projectFilter}
          ORDER BY id`,
        params,
      );
      return result.rows.map(toDeploymentRef);
    });
  }

  /**
   * 列出某智能体在**调用方作为成员的项目**里的部署。
   *
   * `project_members` 与 `agent_deployments` 的 JOIN **两侧**都带 `tenant_id`（ES-56）——
   * 只在一侧带的话，跨租户的成员行会把别的租户的部署带出来。
   */
  async listAgentDeploymentsForMember(
    ctx: RequestContext,
    agentId: string,
    userId: string,
  ): Promise<readonly AgentDeploymentRef[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<DeploymentDbRow>(
        `SELECT d.id, d.project_id, d.environment_id
           FROM agent_deployments d
           JOIN project_members m
             ON m.tenant_id = d.tenant_id
            AND m.project_id = d.project_id
            AND m.user_id = $3
          WHERE d.tenant_id = $1
            AND d.agent_id = $2
            AND d.status <> 'deleted'
          ORDER BY d.id`,
        [ctx.tenant_id, agentId, userId],
      );
      return result.rows.map(toDeploymentRef);
    });
  }

  /** 找一条**属于该智能体**的部署。 */
  async findDeployment(
    ctx: RequestContext,
    agentId: string,
    deploymentId: string,
  ): Promise<AgentDeploymentRef | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<DeploymentDbRow>(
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
      return row === undefined ? null : toDeploymentRef(row);
    });
  }

  /** 列出某条部署下的实例 id（**升序**）。 */
  async listInstanceIds(ctx: RequestContext, deploymentId: string): Promise<readonly string[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string }>(
        `SELECT id
           FROM agent_instances
          WHERE tenant_id = $1
            AND deployment_id = $2
          ORDER BY id`,
        [ctx.tenant_id, deploymentId],
      );
      return result.rows.map((row) => row.id);
    });
  }

  /**
   * 写部署层配置项 + 审计 + 发件箱事件（**同一个事务**）。
   */
  async applyDeploymentConfig(
    ctx: RequestContext,
    write: DeploymentConfigWrite,
  ): Promise<DeploymentConfigWriteResult> {
    return this.tenantQuery(ctx, async (client) => {
      const entries = Object.entries(write.items);
      for (const [key, value] of entries) {
        await client.query(
          `INSERT INTO agent_config_items
             (id, tenant_id, scope_type, scope_id, key, value_json, version, created_by)
           VALUES ($1, $2, 'deployment', $3, $4, $5::jsonb, 1, $6)
           ON CONFLICT (tenant_id, scope_type, scope_id, key)
           DO UPDATE SET value_json = EXCLUDED.value_json,
                         version = agent_config_items.version + 1,
                         updated_at = now()`,
          [
            newId("config"),
            ctx.tenant_id,
            write.deployment_id,
            key,
            // `null` 是**合法取值**（SC-05：删除该键），所以序列化成 JSON `null`，
            // 而不是 SQL `NULL`——后者会被 `value_json NOT NULL` 拒掉。
            JSON.stringify(value ?? null),
            ctx.subject,
          ],
        );
      }

      // 事务内汇总：该作用域**写入后**的版本合计（各行 `version` 之和）。
      const versionResult = await client.query<{ scope_version: number }>(
        `SELECT COALESCE(SUM(version), 0)::int AS scope_version
           FROM agent_config_items
          WHERE tenant_id = $1
            AND scope_type = 'deployment'
            AND scope_id = $2`,
        [ctx.tenant_id, write.deployment_id],
      );
      const scopeVersion = versionResult.rows[0]?.scope_version ?? 0;

      await this.writeAudit(client, ctx, write.audit, scopeVersion);
      await this.writeOutbox(client, ctx, write.outbox, scopeVersion);

      const itemsResult = await client.query<ConfigItemDbRow>(
        `SELECT ${CONFIG_ITEM_COLUMNS}
           FROM agent_config_items
          WHERE tenant_id = $1
            AND scope_type = 'deployment'
            AND scope_id = $2
          ORDER BY key`,
        [ctx.tenant_id, write.deployment_id],
      );
      return {
        scope_version: scopeVersion,
        items: itemsResult.rows.map((row) => toConfigItem(row)),
      };
    });
  }

  /** 写审计行（**脱敏后**再落库，ADR-0006 §29 / ES-61）。 */
  private async writeAudit(
    client: PoolClient,
    ctx: RequestContext,
    audit: DeploymentConfigWrite["audit"],
    scopeVersion: number,
  ): Promise<void> {
    const detail = sanitizeAuditDetail({ ...(audit.detail ?? {}), version: scopeVersion });
    await client.query(
      `INSERT INTO audit_events
         (id, tenant_id, project_id, actor_id, actor_type, action,
          resource_type, resource_id, trace_id, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
      [
        newId("audit"),
        ctx.tenant_id,
        ctx.project_id.length === 0 ? null : ctx.project_id,
        ctx.subject,
        toStoredActorType(ctx.principal_type),
        audit.action,
        audit.resource_type,
        audit.resource_id ?? null,
        ctx.trace_id,
        JSON.stringify(detail),
      ],
    );
  }

  /** 写发件箱事件（幂等键在事务内按 ADR-0010 决策 10 构造）。 */
  private async writeOutbox(
    client: PoolClient,
    ctx: RequestContext,
    outbox: ConfigOutboxEvent,
    scopeVersion: number,
  ): Promise<void> {
    const dedupeKey = [
      outbox.event_type,
      outbox.aggregate_type,
      outbox.aggregate_id,
      String(scopeVersion),
    ].join(DEDUPE_SEPARATOR);
    await client.query(
      `INSERT INTO event_outbox
         (id, tenant_id, project_id, event_type, aggregate_type, aggregate_id,
          payload, dedupe_key, status, attempts, next_retry_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, 'pending', 0, now())`,
      [
        newId("event"),
        ctx.tenant_id,
        ctx.project_id.length === 0 ? null : ctx.project_id,
        outbox.event_type,
        outbox.aggregate_type,
        outbox.aggregate_id,
        JSON.stringify({ ...outbox.payload, version: scopeVersion }),
        dedupeKey,
      ],
    );
  }
}

/** 行 → 配置项。 */
function toConfigItem(row: ConfigItemDbRow): ConfigItemRow {
  return {
    scope_type: row.scope_type as ConfigScopeType,
    scope_id: row.scope_id,
    key: row.key,
    value_json: row.value_json,
    version: row.version,
    updated_at: toIsoString(row.updated_at),
  };
}

/** 行 → 部署引用。 */
function toDeploymentRef(row: DeploymentDbRow): AgentDeploymentRef {
  return {
    deployment_id: row.id,
    project_id: row.project_id,
    environment_id: row.environment_id,
  };
}

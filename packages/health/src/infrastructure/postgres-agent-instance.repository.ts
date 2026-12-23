/**
 * 运行实例的 PostgreSQL 实现。
 *
 * **强制约束**：
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行；
 *   ④ 只有 `updateHealthStatus` 能写 `health_status`（CT-49）——
 *      其余写方法**只碰时间戳与状态位**，SQL 文本里都不得出现 `health_status`。
 *
 * ## 读路径为什么要 join 两张表
 *
 * 裁决器需要两个来自别处的事实：
 *
 *   - **期望态**（`agent_deployments.status`）——判定规则 -2（I-8 冻结）靠它；
 *   - **心跳参数**（`agent_versions.manifest->'health'`）——
 *     `heartbeat_interval_sec` / `offline_timeout_sec` 是 Manifest 声明的（C-49：manifest 是唯一真源），
 *     不在 `agent_instances` 表里冗余存一份。
 *
 * 两个 join 都带 `tenant_id` 条件——RLS 只对**被访问的表**生效，
 * join 目标若不带租户条件，仍会漏出跨租户行。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AgentInstanceRecord,
  AgentInstanceRepository,
} from "../application/agent-instance.repository";
import type { HealthStatus } from "../domain/health-evaluator";
import type { DeploymentStatus } from "../domain/deployment-status";

/** `agent_instances` + 部署期望态 + Manifest 健康参数的行形状。 */
interface InstanceRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly agent_id: string;
  readonly deployment_id: string | null;
  readonly deployment_status: string | null;
  readonly health_status: string;
  readonly manually_offlined: boolean;
  readonly last_heartbeat_at: Date | string | null;
  readonly last_status_report_at: Date | string | null;
  readonly heartbeat_interval_sec: number | null;
  readonly offline_timeout_sec: number | null;
}

/** `agent_instances` 的显式列清单 + 两个 join 出来的派生列（ES-54）。 */
const INSTANCE_COLUMNS = `i.id, i.tenant_id, i.agent_id, i.deployment_id,
       d.status AS deployment_status,
       i.health_status, i.manually_offlined,
       i.last_heartbeat_at, i.last_status_report_at,
       NULLIF(v.manifest->'health'->>'heartbeat_interval_sec', '')::int AS heartbeat_interval_sec,
       NULLIF(v.manifest->'health'->>'offline_timeout_sec', '')::int AS offline_timeout_sec`;

/** 两个 join 的固定写法（都带租户条件）。 */
const INSTANCE_JOINS = `  LEFT JOIN agent_deployments d
             ON d.id = i.deployment_id AND d.tenant_id = i.tenant_id
  LEFT JOIN agent_versions v
             ON v.id = d.version_id AND v.tenant_id = i.tenant_id`;

/** 把 `TIMESTAMPTZ` 归一成 `Date`（`null` 保持 `null`）。 */
function toDate(value: Date | string | null): Date | null {
  if (value === null) {
    return null;
  }
  return value instanceof Date ? value : new Date(value);
}

/** 把行映射成只读投影。 */
function toRecord(row: InstanceRow): AgentInstanceRecord {
  return {
    instance_id: row.id,
    tenant_id: row.tenant_id,
    agent_id: row.agent_id,
    deployment_id: row.deployment_id ?? undefined,
    deployment_status: (row.deployment_status as DeploymentStatus | null) ?? null,
    health_status: row.health_status,
    manually_offlined: row.manually_offlined,
    last_heartbeat_at: toDate(row.last_heartbeat_at),
    last_status_report_at: toDate(row.last_status_report_at),
    heartbeat_interval_sec: row.heartbeat_interval_sec,
    offline_timeout_sec: row.offline_timeout_sec,
  };
}

export class PostgresAgentInstanceRepository implements AgentInstanceRepository {
  constructor(private readonly pool: Pool) {}

  async findByInstance(
    ctx: RequestContext,
    instanceId: string,
  ): Promise<AgentInstanceRecord | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<InstanceRow>(
        `SELECT ${INSTANCE_COLUMNS}
           FROM agent_instances i
${INSTANCE_JOINS}
          WHERE i.tenant_id = $1
            AND i.id = $2
          LIMIT 1`,
        [ctx.tenant_id, instanceId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toRecord(row);
    });
  }

  async findByAgent(ctx: RequestContext, agentId: string): Promise<AgentInstanceRecord[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<InstanceRow>(
        `SELECT ${INSTANCE_COLUMNS}
           FROM agent_instances i
${INSTANCE_JOINS}
          WHERE i.tenant_id = $1
            AND i.agent_id = $2
          ORDER BY i.created_at ASC, i.id ASC`,
        [ctx.tenant_id, agentId],
      );
      return result.rows.map(toRecord);
    });
  }

  async listEvaluableInstances(ctx: RequestContext): Promise<AgentInstanceRecord[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<InstanceRow>(
        `SELECT ${INSTANCE_COLUMNS}
           FROM agent_instances i
${INSTANCE_JOINS}
          WHERE i.tenant_id = $1
          ORDER BY i.id ASC`,
        [ctx.tenant_id],
      );
      return result.rows.map(toRecord);
    });
  }

  async touchHeartbeat(ctx: RequestContext, instanceId: string, at: Date): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `UPDATE agent_instances
            SET last_heartbeat_at = $3,
                updated_at = now()
          WHERE tenant_id = $1
            AND id = $2`,
        [ctx.tenant_id, instanceId, at],
      );
    });
  }

  async touchStatusReport(ctx: RequestContext, instanceId: string, at: Date): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `UPDATE agent_instances
            SET last_status_report_at = $3,
                updated_at = now()
          WHERE tenant_id = $1
            AND id = $2`,
        [ctx.tenant_id, instanceId, at],
      );
    });
  }

  async setManuallyOfflined(
    ctx: RequestContext,
    agentId: string,
    offlined: boolean,
  ): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      // 跨租户命中 0 行时**静默过滤**（C-64）：RLS 不报错，越权判定靠归属查询，不靠行数。
      await client.query(
        `UPDATE agent_instances
            SET manually_offlined = $3,
                updated_at = now()
          WHERE tenant_id = $1
            AND agent_id = $2`,
        [ctx.tenant_id, agentId, offlined],
      );
    });
  }

  async updateHealthStatus(
    ctx: RequestContext,
    instanceId: string,
    healthStatus: HealthStatus,
  ): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `UPDATE agent_instances
            SET health_status = $3,
                updated_at = now()
          WHERE tenant_id = $1
            AND id = $2`,
        [ctx.tenant_id, instanceId, healthStatus],
      );
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

/**
 * 探测目标仓储的 PostgreSQL 实现。
 *
 * **强制约束**：
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56 / R-05）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 只读——探测目标路径**不得**写观测态（C-08 / CT-49）；
 *   ④ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行。
 *
 * ## 为什么要 join 四张表
 *
 * 探测需要的事实分散在四处，**任何一处单独拿出来都不够**：
 *
 *   | 表                     | 贡献的事实                                     |
 *   | ---------------------- | ---------------------------------------------- |
 *   | `agent_instances`      | 实例 id / 智能体 id / 部署 id / 人工下线标记    |
 *   | `agent_deployments`    | **期望态**（`status`）——该不该探               |
 *   | `agent_versions`       | Manifest 的 `runtime.base_url` / `runtime.health_path` / `health.heartbeat_interval_sec`（C-49） |
 *   | `agent_health_evidence`| 最近一条 `source='probe'` 证据的 `created_at` 与 `consecutive_fail` |
 *
 * 每个 join 都带 `tenant_id` 条件——RLS 只对**被访问的表**生效，
 * join 目标若不带租户条件，仍会漏出跨租户行。
 *
 * ## 最近一次探测证据用 LATERAL 取
 *
 * "每个实例最近一条 `probe` 证据"是标准的 top-1-per-group 查询。
 * 用 `LEFT JOIN LATERAL (... ORDER BY created_at DESC, id DESC LIMIT 1) ... ON TRUE`
 * 一次取完：没有探测过的实例拿到 `NULL`，`consecutive_fail` 用 `COALESCE` 兜成 0。
 * 排序用 `created_at DESC, id DESC`——`created_at` 是平台侧时间（可能同一毫秒），
 * `id` 是 `BIGSERIAL`，用它做**稳定的**次序（否则同一时刻的两条证据顺序不定）。
 */

import type { Pool } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  ProbeTargetRecord,
  ProbeTargetRepository,
} from "../application/probe-target.repository";
import type { DeploymentStatus } from "../domain/deployment-status";

/** 探测目标读路径的行形状。 */
interface ProbeTargetRow {
  readonly instance_id: string;
  readonly agent_id: string;
  readonly deployment_id: string | null;
  readonly deployment_status: string | null;
  readonly manually_offlined: boolean;
  readonly base_url: string | null;
  readonly health_path: string | null;
  readonly heartbeat_interval_sec: number | null;
  readonly last_probe_at: Date | string | null;
  readonly consecutive_fail: number | null;
}

/** 显式列清单（ES-54：禁止 `SELECT *`）。 */
const TARGET_COLUMNS = `i.id AS instance_id,
       i.agent_id,
       i.deployment_id,
       d.status AS deployment_status,
       i.manually_offlined,
       NULLIF(v.manifest->'runtime'->>'base_url', '') AS base_url,
       NULLIF(v.manifest->'runtime'->>'health_path', '') AS health_path,
       NULLIF(v.manifest->'health'->>'heartbeat_interval_sec', '')::int AS heartbeat_interval_sec,
       p.last_probe_at,
       COALESCE(p.consecutive_fail, 0) AS consecutive_fail`;

/** 两个 join + 最近一条探测证据（都带租户条件）。 */
const TARGET_JOINS = `  LEFT JOIN agent_deployments d
             ON d.id = i.deployment_id AND d.tenant_id = i.tenant_id
  LEFT JOIN agent_versions v
             ON v.id = d.version_id AND v.tenant_id = i.tenant_id
  LEFT JOIN LATERAL (
        SELECT e.created_at AS last_probe_at, e.consecutive_fail
          FROM agent_health_evidence e
         WHERE e.tenant_id = i.tenant_id
           AND e.instance_id = i.id
           AND e.source = 'probe'
         ORDER BY e.created_at DESC, e.id DESC
         LIMIT 1
  ) p ON TRUE`;

/** 把 `TIMESTAMPTZ` 归一成 `Date`（`null` 保持 `null`）。 */
function toDate(value: Date | string | null): Date | null {
  if (value === null) {
    return null;
  }
  return value instanceof Date ? value : new Date(value);
}

/** 把行映射成只读投影。 */
function toRecord(row: ProbeTargetRow): ProbeTargetRecord {
  return {
    instance_id: row.instance_id,
    agent_id: row.agent_id,
    deployment_id: row.deployment_id ?? undefined,
    deployment_status: (row.deployment_status as DeploymentStatus | null) ?? null,
    manually_offlined: row.manually_offlined,
    base_url: row.base_url ?? "",
    health_path: row.health_path ?? "",
    heartbeat_interval_sec: row.heartbeat_interval_sec,
    last_probe_at: toDate(row.last_probe_at),
    consecutive_fail: row.consecutive_fail ?? 0,
  };
}

export class PostgresProbeTargetRepository implements ProbeTargetRepository {
  constructor(private readonly pool: Pool) {}

  async listProbeTargets(ctx: RequestContext): Promise<ProbeTargetRecord[]> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, async (client) => {
      const result = await client.query<ProbeTargetRow>(
        `SELECT ${TARGET_COLUMNS}
           FROM agent_instances i
${TARGET_JOINS}
          WHERE i.tenant_id = $1
          ORDER BY i.id ASC`,
        [ctx.tenant_id],
      );
      return result.rows.map(toRecord);
    });
  }
}

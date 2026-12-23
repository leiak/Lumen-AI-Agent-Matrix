/**
 * 健康证据的 PostgreSQL 实现。
 *
 * **强制约束**（与注册链路一致）：
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行；
 *   ④ 本仓储**只写证据**，没有任何写观测态的方法——C-08 铁律在**端口形状**上成立。
 *
 * ## 为什么还要再挡一次 `unknown`
 *
 * DDL 的 CHECK 约束已经保证 `observed_status` 不含 `unknown`，
 * 但 CHECK 违约会以 PostgreSQL 原始错误（`23514`）冒到接口层，
 * 客户端拿到的是 500 而不是可解释的 `10001`。
 * 所以在**入库之前**就把它拦下来（TC-HEALTH-REPO-2）。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  HealthEvidenceRecord,
  HealthEvidenceRepository,
  HealthEvidenceSnapshot,
  NewHealthEvidence,
} from "../application/health-evidence.repository";
import type { EvidenceSource, ObservedStatus } from "../domain/health-evaluator";

/** `agent_health_evidence` 的行形状。 */
interface EvidenceRow {
  readonly source: string;
  readonly observed_status: string;
  readonly created_at: Date | string;
  readonly observed_at: Date | string;
  readonly consecutive_fail: number;
}

/** 证据状态的闭集（**不含** `unknown`——证据是"发生了什么"，不是"不知道"）。 */
const OBSERVED_STATUSES: readonly ObservedStatus[] = [
  "healthy",
  "degraded",
  "unhealthy",
  "unreachable",
];

/** `agent_health_evidence` 的显式列清单（ES-54）。 */
const EVIDENCE_COLUMNS = `source, observed_status, created_at, observed_at, consecutive_fail`;

/** 把 `TIMESTAMPTZ` 归一成 `Date`。 */
function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

/** 证据来源的闭集（与 DDL 的 CHECK 对齐）。 */
const SOURCES: readonly EvidenceSource[] = ["heartbeat", "probe", "status_report", "invoke"];

export class PostgresHealthEvidenceRepository implements HealthEvidenceRepository {
  constructor(private readonly pool: Pool) {}

  async insert(ctx: RequestContext, evidence: NewHealthEvidence): Promise<void> {
    if (!OBSERVED_STATUSES.includes(evidence.observed_status)) {
      throw new PlatformError(
        ERROR_CODES.INVALID_PARAM,
        `证据状态取值非法：${String(evidence.observed_status)}（闭集不含 unknown）`,
      );
    }
    if (!SOURCES.includes(evidence.source)) {
      throw new PlatformError(
        ERROR_CODES.INVALID_PARAM,
        `证据来源取值非法：${String(evidence.source)}`,
      );
    }

    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `INSERT INTO agent_health_evidence
           (tenant_id, agent_id, instance_id, deployment_id, source, observed_status,
            observed_at, consecutive_fail, detail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
        [
          ctx.tenant_id,
          evidence.agent_id,
          evidence.instance_id,
          evidence.deployment_id ?? null,
          evidence.source,
          evidence.observed_status,
          evidence.observed_at,
          evidence.consecutive_fail,
          JSON.stringify(evidence.detail ?? {}),
        ],
      );
    });
  }

  async findLatestPerSource(
    ctx: RequestContext,
    instanceId: string,
  ): Promise<HealthEvidenceSnapshot> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<EvidenceRow>(
        `SELECT DISTINCT ON (source)
                ${EVIDENCE_COLUMNS}
           FROM agent_health_evidence
          WHERE tenant_id = $1
            AND instance_id = $2
          ORDER BY source, created_at DESC, id DESC`,
        [ctx.tenant_id, instanceId],
      );

      const snapshot: {
        heartbeat: HealthEvidenceRecord | null;
        status_report: HealthEvidenceRecord | null;
        probe: HealthEvidenceRecord | null;
      } = { heartbeat: null, status_report: null, probe: null };

      for (const row of result.rows) {
        const record: HealthEvidenceRecord = {
          source: row.source as EvidenceSource,
          observed_status: row.observed_status as ObservedStatus,
          created_at: toDate(row.created_at),
          observed_at: toDate(row.observed_at),
          consecutive_fail: row.consecutive_fail,
        };
        if (row.source === "heartbeat") {
          snapshot.heartbeat = record;
        } else if (row.source === "status_report") {
          snapshot.status_report = record;
        } else if (row.source === "probe") {
          snapshot.probe = record;
        }
      }

      return snapshot;
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

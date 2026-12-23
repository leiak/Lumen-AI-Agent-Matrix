/**
 * 部署级派生态的 PostgreSQL 实现。
 *
 * **强制约束**：
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行；
 *   ④ 写路径**只**改 `runtime_status`（缓存列），**绝不**碰期望态 `status`
 *      ——期望态由**人**和**编排**改，派生态只是它的投影。
 *
 * ## 读路径为什么要把实例观测态"塞"进一行
 *
 * 派生态合成需要两样东西：部署的**期望态**（`agent_deployments.status`）
 * 与它名下实例的**观测态**（`agent_instances.health_status`）。
 *
 * 用一个 `ARRAY(SELECT …)` 子查询把实例观测态聚成数组，是因为：
 *
 *   - 部署**一个都不能漏**（`LEFT JOIN` + 聚合会把无实例的部署弄丢，
 *     于是"刚注册还没起来的部署"永远停留在上一次的缓存值上）；
 *   - 聚合发生在**领域层**（`aggregateInstanceHealth`），
 *     仓储只负责"把事实取出来"，不做任何判断。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  DeploymentRuntimeRecord,
  DeploymentRuntimeRepository,
} from "../application/deployment-runtime.repository";
import { isDeploymentStatus } from "../domain/deployment-status";
import { HEALTH_STATUSES } from "../domain/health-evaluator";
import type { HealthStatus } from "../domain/health-evaluator";
import type { RuntimeStatus } from "../domain/runtime-status";

/** `agent_deployments` + 聚合实例观测态的行形状。 */
interface DeploymentRuntimeRow {
  readonly id: string;
  readonly agent_id: string;
  readonly status: string;
  readonly runtime_status: string | null;
  readonly instance_health_statuses: readonly string[] | null;
}

/** 派生态缓存列的取值闭集（与 DDL 的 CHECK 一致）。 */
const RUNTIME_STATUSES: readonly RuntimeStatus[] = [
  "online",
  "degraded",
  "offline",
  "disabled",
  "unknown",
];

export class PostgresDeploymentRuntimeRepository implements DeploymentRuntimeRepository {
  constructor(private readonly pool: Pool) {}

  async listWithInstanceHealth(ctx: RequestContext): Promise<DeploymentRuntimeRecord[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<DeploymentRuntimeRow>(
        `SELECT d.id,
                d.agent_id,
                d.status,
                d.runtime_status,
                ARRAY(SELECT i.health_status
                        FROM agent_instances i
                       WHERE i.tenant_id = d.tenant_id
                         AND i.deployment_id = d.id
                       ORDER BY i.id ASC) AS instance_health_statuses
           FROM agent_deployments d
          WHERE d.tenant_id = $1
          ORDER BY d.id ASC`,
        [ctx.tenant_id],
      );

      const records: DeploymentRuntimeRecord[] = [];
      for (const row of result.rows) {
        const record = toRecord(row);
        // 期望态不在闭集内 → 该部署**不参与派生**（合成表 §5 里没有它）。
        // DDL 的 CHECK 本来就拦住了这种值；这里是第二道防线（fail-closed）。
        if (record !== null) {
          records.push(record);
        }
      }
      return records;
    });
  }

  async updateRuntimeStatus(
    ctx: RequestContext,
    deploymentId: string,
    runtimeStatus: RuntimeStatus,
  ): Promise<void> {
    // 闭集校验放在 SQL 之前：脏值不得灌进缓存列（DDL 的 CHECK 是最后一道防线）。
    if (!RUNTIME_STATUSES.includes(runtimeStatus)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "runtime_status 不在闭集内", {
        runtime_status: runtimeStatus,
      });
    }

    await this.tenantQuery(ctx, async (client) => {
      // 跨租户命中 0 行时**静默过滤**（C-64）：RLS 不报错，越权判定靠归属查询，不靠行数。
      await client.query(
        `UPDATE agent_deployments
            SET runtime_status = $3,
                updated_at = now()
          WHERE tenant_id = $1
            AND id = $2`,
        [ctx.tenant_id, deploymentId, runtimeStatus],
      );
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

/** 把行映射成只读投影；期望态不在闭集内时返回 `null`（该部署不参与派生）。 */
function toRecord(row: DeploymentRuntimeRow): DeploymentRuntimeRecord | null {
  if (!isDeploymentStatus(row.status)) {
    return null;
  }
  return {
    deployment_id: row.id,
    agent_id: row.agent_id,
    expected_status: row.status,
    runtime_status: row.runtime_status ?? "unknown",
    instance_health_statuses: toHealthStatuses(row.instance_health_statuses),
  };
}

/** 剔除不在闭集内的观测态（坏值不得让部署看起来健康）。 */
function toHealthStatuses(values: readonly string[] | null): HealthStatus[] {
  if (values === null) {
    return [];
  }
  return values.filter((value): value is HealthStatus =>
    (HEALTH_STATUSES as readonly string[]).includes(value),
  );
}

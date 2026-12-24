/**
 * 清理动作的 PostgreSQL 实现（**唯一**出现清理 SQL 的地方）。
 *
 * **契约依据**：`docs/security/data-retention-and-masking.md` §4.2（各表的清理语句形态）、
 * §4.1（通用规则）、DM-13（非超级用户 / 按租户分批 / 显式时间谓词）、DM-14。
 *
 * ## 四条纪律
 *
 *   ① **显式 `tenant_id`**：每条 SQL 都把 `tenant_id = $1` 写出来，
 *      不依赖 RLS"顺手"过滤——RLS 是**兜底**，不是条件（DM-13）。
 *   ② **显式时间谓词**：没有任何一条是无条件 `DELETE FROM <表>`（DM-14）。
 *      唯一的例外是 `agent_config_items`，它的保留条件是**存在性谓词**
 *      （作用域主体已不存在），见该条 SQL 的注释。
 *   ③ **分批提交**：一批一个事务，避免长事务撑爆 WAL 与全表锁
 *      （§4.1「事务」行 / ADR-0010 §4）。
 *   ④ **不用 `DELETE ... LIMIT`**：PostgreSQL **不支持**该语法，
 *      必须写成 `DELETE ... WHERE id IN (SELECT ... LIMIT n)`。
 *      文档 §4.3 的骨架写的是 `DELETE ... LIMIT 10000`，本实现按
 *      PostgreSQL 的真实语法落地（记在 [C-131](../../conflict-ledger.md)）。
 */

import type { Pool } from "pg";
import { TenantRepository } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type { CleanupTarget, CleanupTargetId } from "../domain/cleanup-target";
import type { RetentionCleanupRepository } from "../application/retention-cleanup.port";

/** 一张表的清理语句。 */
interface CleanupStatement {
  /** 完整的 `DELETE` 语句（`$1` = tenant_id，`$2` = cutoff，`$3` = batch）。 */
  readonly sql: string;
  /** 该语句是否用到截止线（`false` 时参数少一个）。 */
  readonly usesCutoff: boolean;
}

/**
 * 八张表的清理语句。
 *
 * 形态与文档 §4.2 的表格逐条对应；门禁 `check_retention.py` 会比对
 * "表名集合"与"是否带时间谓词"两项，漂移即失败。
 */
const CLEANUP_STATEMENTS: Record<CleanupTargetId, CleanupStatement> = {
  call_records: {
    usesCutoff: true,
    sql: `DELETE FROM call_records
           WHERE id IN (
             SELECT id
               FROM call_records
              WHERE tenant_id = $1
                AND started_at < $2
              ORDER BY started_at ASC
              LIMIT $3
           )`,
  },
  audit_events: {
    usesCutoff: true,
    sql: `DELETE FROM audit_events
           WHERE id IN (
             SELECT id
               FROM audit_events
              WHERE tenant_id = $1
                AND created_at < $2
              ORDER BY created_at ASC
              LIMIT $3
           )`,
  },
  tasks: {
    usesCutoff: true,
    sql: `DELETE FROM tasks
           WHERE id IN (
             SELECT id
               FROM tasks
              WHERE tenant_id = $1
                AND created_at < $2
                AND status IN ('succeeded','failed','canceled','timeout')
              ORDER BY created_at ASC
              LIMIT $3
           )`,
  },
  event_outbox: {
    usesCutoff: true,
    sql: `DELETE FROM event_outbox
           WHERE id IN (
             SELECT id
               FROM event_outbox
              WHERE tenant_id = $1
                AND status IN ('published','dead_lettered')
                AND created_at < $2
              ORDER BY created_at ASC
              LIMIT $3
           )`,
  },
  agent_health_evidence: {
    usesCutoff: true,
    // "实例已下线" = 人工下线标记（C-84）或观测态判定为不可达。
    sql: `DELETE FROM agent_health_evidence
           WHERE id IN (
             SELECT e.id
               FROM agent_health_evidence e
              WHERE e.tenant_id = $1
                AND e.observed_at < $2
                AND EXISTS (
                  SELECT 1
                    FROM agent_instances i
                   WHERE i.id = e.instance_id
                     AND (i.manually_offlined OR i.health_status = 'unreachable')
                )
              ORDER BY e.observed_at ASC
              LIMIT $3
           )`,
  },
  agent_config_items: {
    // 保留条件是**存在性谓词**：作用域主体（部署）已不存在。
    // 这类孤儿行是"级联删除没覆盖到"的残留——正常路径由
    // `ON DELETE CASCADE` 清理，这里只兜底漏网的那部分。
    //
    // 部署是**软删除**的（`status='deleted'` + `deleted_at`），
    // 所以"主体不存在"= **没有这一行** **或** 这一行已被软删除；
    // 只判"没有这一行"的话，软删除的部署留下的配置项会永远留着。
    usesCutoff: false,
    sql: `DELETE FROM agent_config_items
           WHERE id IN (
             SELECT c.id
               FROM agent_config_items c
              WHERE c.tenant_id = $1
                AND c.scope_type = 'deployment'
                AND NOT EXISTS (
                  SELECT 1
                    FROM agent_deployments d
                   WHERE d.id = c.scope_id
                     AND d.status <> 'deleted'
                     AND d.deleted_at IS NULL
                )
              LIMIT $3
           )`,
  },
  agent_credentials_inbound: {
    usesCutoff: true,
    sql: `DELETE FROM agent_credentials_inbound
           WHERE id IN (
             SELECT id
               FROM agent_credentials_inbound
              WHERE tenant_id = $1
                AND status = 'revoked'
                AND revoked_at IS NOT NULL
                AND revoked_at < $2
              LIMIT $3
           )`,
  },
  agent_credentials_outbound: {
    usesCutoff: true,
    sql: `DELETE FROM agent_credentials_outbound
           WHERE id IN (
             SELECT id
               FROM agent_credentials_outbound
              WHERE tenant_id = $1
                AND status = 'revoked'
                AND revoked_at IS NOT NULL
                AND revoked_at < $2
              LIMIT $3
           )`,
  },
};

export class PostgresRetentionCleanupRepository
  extends TenantRepository
  implements RetentionCleanupRepository
{
  constructor(pool: Pool) {
    super(pool);
  }

  async deleteBatch(
    ctx: RequestContext,
    target: CleanupTarget,
    cutoff: Date | undefined,
    batchSize: number,
  ): Promise<number> {
    const statement = CLEANUP_STATEMENTS[target.id];
    if (statement === undefined) {
      throw new Error(`清理目标 ${target.id} 没有对应的清理语句`);
    }
    if (statement.usesCutoff && cutoff === undefined) {
      throw new Error(`清理目标 ${target.id} 需要时间截止线`);
    }
    if (!Number.isInteger(batchSize) || batchSize < 1) {
      throw new Error(`清理批量大小必须是 ≥ 1 的整数，实际是：${String(batchSize)}`);
    }

    const params: readonly unknown[] = statement.usesCutoff
      ? [ctx.tenant_id, cutoff, batchSize]
      : [ctx.tenant_id, batchSize];

    // 一批一个事务：租户上下文与删除写在同一个事务里（ES-10 / ADR-0013）。
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query(statement.sql, params as unknown[]);
      return result.rowCount ?? 0;
    });
  }
}

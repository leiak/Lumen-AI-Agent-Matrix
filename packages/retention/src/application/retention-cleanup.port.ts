/**
 * 清理动作的**持久化端口**（Port）。
 *
 * 契约依据：`docs/security/data-retention-and-masking.md` §4.1 / §4.2、
 * DM-13（非超级用户、按租户分批）/ DM-14（显式时间谓词）。
 *
 * ## 为什么一批一次
 *
 * 端口的粒度是"**删一批**"，不是"删干净"。原因有两条：
 *
 *   ① **事务边界**：大表批量 `DELETE` 必须分批提交，否则一次长事务
 *      撑爆 WAL、并把整张表锁住（§4.1「事务」行）；
 *   ② **可控**：一批返回的行数告诉用例层"还有没有下一批"，
 *      用例层据此决定要不要继续——这个判断不该由 SQL 拼出来的行数隐式决定。
 *
 * 实现必须保证：删除在**带 `app.tenant_id` 的事务**里执行，
 * 且 `tenant_id` 条件与时间谓词**显式写在 SQL 里**。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { CleanupTarget } from "../domain/cleanup-target";

/** 清理动作的持久化端口。 */
export interface RetentionCleanupRepository {
  /**
   * 在**一个事务**里删除一批过期行。
   *
   * @param ctx 租户上下文（实现必须用它设置 `app.tenant_id`）。
   * @param target 清理目标（表 + 过期方式）。
   * @param cutoff 时间截止线；`target.expiry === "orphan"` 时为 `undefined`。
   * @param batchSize 本批最多删除多少行。
   * @returns 本批实际删除的行数（`0` 表示已经没有更多过期数据）。
   */
  deleteBatch(
    ctx: RequestContext,
    target: CleanupTarget,
    cutoff: Date | undefined,
    batchSize: number,
  ): Promise<number>;
}

/**
 * 租户目录的**持久化端口**（Port）。
 *
 * **契约依据**：`docs/domain/tenancy-isolation.md`（RLS 强制规则）、
 * `docs/data/database-ddl.sql`（`tenants` 表）、`docs/contracts/health-heartbeat.md` §3。
 *
 * ## 为什么需要"枚举租户"这个端口
 *
 * Health Evaluator 是**平台级**的裁决器：它必须裁决**每一个租户**的实例。
 * 而 RLS 的兜底逻辑是"看不见的行就等于没有"——在一个只带 `app.tenant_id` 的
 * 连接里，worker 只能看见**一个**租户的行。
 *
 * 破解办法不是关掉 RLS，而是：`tenants` 表**不在** RLS 列表内
 * （它就是租户的**名录**，本身不是租户数据），worker 先读出租户 id，
 * 再**逐个租户**建立带 `app.tenant_id` 的上下文去裁决。
 *
 * ## 这个端口**故意**跨租户
 *
 * 它的实现必须以**跨租户事务**（`tenantId: null`）执行——这是全平台唯一
 * 允许这么做的读路径。因此实现**必须**校验调用方是 `internal` 主体：
 * 一个来自 HTTP 的用户请求绝不能枚举租户。
 *
 * 端口签名仍然带 `ctx`（C-10 的强制点：仓储方法不得隐式读取租户），
 * 实现用它来**校验主体类型**，而不是用它来过滤行。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 租户目录的持久化端口。 */
export interface TenantDirectoryRepository {
  /**
   * 列出平台上的**全部**租户 id。
   *
   * @param ctx 调用方上下文——实现必须校验它是 `internal` 主体。
   */
  listTenantIds(ctx: RequestContext): Promise<readonly string[]>;
}

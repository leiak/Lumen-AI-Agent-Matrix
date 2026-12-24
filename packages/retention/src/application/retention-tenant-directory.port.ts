/**
 * 租户目录端口（**只读**、跨租户）。
 *
 * ## 为什么这个端口在本包，而不是复用 `packages/health` 的那个
 *
 * 工程规范 **ES-14** 把 `packages/` 分成"横切底座"与"垂直切片"两类，
 * 并规定**垂直切片之间禁止互相依赖**。`packages/health` 是观测态垂直切片，
 * `packages/retention` 是保留期垂直切片——两者互相依赖就违反 ES-14。
 *
 * 所以本包**自己声明**这个端口（形状与 `packages/alert` 的 `AlertTenantDirectory` 一致），
 * 由**应用**把它接到具体实现上：
 * `apps/worker-cleanup` 用 `packages/health` 的 `PostgresTenantDirectoryRepository`
 * （跨租户只读枚举的唯一实现）来满足它。
 *
 * ## 端口的语义
 *
 *   - **只读**：只允许 `SELECT`——任何写操作都必须回到带租户上下文的
 *     `tenantQuery` 里（跨租户事务是只读事务）；
 *   - **内部专用**：枚举租户是运维动作，只有 `internal` 主体能做；
 *   - **枚举出来的 id 只能用来建立租户上下文**，后续每条 SQL 仍带 `tenant_id` 条件。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 租户目录端口。 */
export interface RetentionTenantDirectory {
  /** 列出平台上的**全部**租户 id。 */
  listTenantIds(ctx: RequestContext): Promise<readonly string[]>;
}

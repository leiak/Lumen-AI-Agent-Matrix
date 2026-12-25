/**
 * 租户名录的**端口**（Port）。
 *
 * 契约依据：`docs/domain/tenancy-isolation.md` §3（跨租户的唯一合法姿势：
 * 先读**租户名录**，再逐租户建立上下文）。
 *
 * ## 跨租户的正确姿势
 *
 * `tasks` 表按 `tenant_id` 隔离（ES-56），一条不带 `tenant_id` 的 `SELECT`
 * 在 RLS 下只会返回空集。所以轮询器**不**写跨租户查询，而是：
 *
 *   ① 用 `internal` 主体读**租户名录**（`tenants` 表不在 RLS 列表内）；
 *   ② 对每个租户**单独**建立带 `app.tenant_id` 的上下文；
 *   ③ 在该上下文里取 `pending` 任务并执行。
 *
 * 每一处碰任务表的 SQL 都带着正确的 `tenant_id`——跨租户的是**编排**，
 * 不是**数据访问**。
 *
 * ## 为什么任务切片自己声明这个端口
 *
 * 租户名录的跨租户只读实现住在**观测态切片**（`@agentvisor/health`），
 * 任务切片**不 import** 它（垂直切片之间禁止互相依赖，ES-14）。
 * 本端口声明任务轮询器需要的**那一个**动作，实现由应用装配
 * （`apps/api` 与 `apps/worker-task` 都接到同一个实现）。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 租户名录端口。 */
export interface TaskTenantDirectory {
  /**
   * 列出平台上的**全部**租户 id。
   *
   * @param ctx 调用方上下文——实现必须校验它是 `internal` 主体。
   */
  listTenantIds(ctx: RequestContext): Promise<readonly string[]>;
}

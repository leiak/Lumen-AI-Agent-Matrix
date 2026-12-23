/**
 * 仓储基类。
 *
 * ## 为什么要有基类
 *
 * 每个 PostgreSQL 仓储都需要做同一件事：**在带租户上下文的事务里执行一段 SQL**。
 * 这件事在实现里有三个**必须同时成立**的部分：
 *
 *   ① 用 `BEGIN` 开事务；
 *   ② 在事务内 `set_config('app.tenant_id', $1, true)`；
 *   ③ 结束时 `COMMIT` / `ROLLBACK`，并把连接归还连接池。
 *
 * 三件事**分开写就会错**。最常见的错法是：把 ② 写成事务外的普通 `SET`，
 * 或者 ③ 漏掉 `ROLLBACK` ——前者会让连接复用时把 A 租户的上下文带进 B 租户的查询
 * （C-64：RLS 对不可见行是静默过滤，**不报任何错**），后者会让异常事务占用连接。
 *
 * 基类把这三件事**绑成一个不可分割的原语**：`tenantQuery`。
 *
 * ## 为什么基类不引入 `@agentvisor/tenancy`
 *
 * `@agentvisor/tenancy` 依赖 `@agentvisor/db`（它要从这里拿 `TenantId`），
 * 反向依赖会形成**包循环**，pnpm workspace 下会直接构建失败。
 *
 * 所以基类只认一个**结构化最小契约**（`TenantScoped`：只要能拿出 `tenant_id`）。
 * `RequestContext` 在结构上满足它，调用点因此**一行都不用改**——
 * 这也是选"结构化最小接口"而不是"引入完整上下文类型"的原因：
 * 数据访问层需要的是**租户标识**，不是**权限信息**。
 */

import type { Pool, PoolClient } from "pg";

import type { TenantScoped } from "./scope";
import { withCrossTenantTransaction, withTenantTransaction } from "./transaction";

export type { TenantScoped };

/**
 * 租户仓储基类。
 *
 * 子类只需在构造时把连接池交给 `super(pool)`，之后所有 SQL 都在
 * `this.tenantQuery(ctx, …)` 里执行。
 */
export abstract class TenantRepository {
  protected constructor(protected readonly pool: Pool) {}

  /**
   * 在带租户上下文的事务里执行一段逻辑。
   *
   * 租户上下文的作用域**只覆盖当前事务**——事务结束自动失效，
   * 因此连接归还连接池时不会残留上一个租户的上下文。
   */
  protected tenantQuery<T>(ctx: TenantScoped, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }

  /**
   * 在**明确的跨租户**事务里执行一段逻辑。
   *
   * 与 `tenantQuery(ctx, …)` 的区别不在实现，而在**读起来的样子**：
   * 跨租户是一个需要被看见的决定，不该和"普通查询"长得一样。
   *
   * ## 使用约束
   *
   * **只允许只读**。它是给"枚举租户"这类场景用的
   * （ADR-0018 决策 7：告警引擎先跨租户只读枚举 `tenants`，
   * 再逐租户开独立事务评估）。
   *
   * 跨租户**写**会让 RLS 完全失效——RLS 的过滤依据就是 `app.tenant_id`，
   * 没有它就没有任何行级兜底（C-10）。
   */
  protected crossTenantQuery<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withCrossTenantTransaction(this.pool, fn);
  }
}

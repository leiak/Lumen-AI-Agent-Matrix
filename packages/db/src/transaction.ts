/**
 * 事务与租户上下文边界。
 *
 * 契约依据：
 *   - ADR-0009 / C-10 —— 全表冗余 `tenant_id` + PostgreSQL RLS 兜底，
 *     应用连接必须 `NOSUPERUSER NOBYPASSRLS`；
 *   - ADR-0013 —— 连接池必须保证 `SET LOCAL app.tenant_id` 的**事务边界**。
 *
 * ## 租户变量的作用域为什么必须等于事务边界
 *
 * `app.tenant_id` 通过 `set_config(..., is_local=true)` 设置，只在**当前事务**内有效。
 * 事务一提交（COMMIT）或回滚（ROLLBACK），设置自动失效——连接归还连接池时
 * 不会残留上一个租户的上下文。
 *
 * 这正是"事务边界"三个字要保证的东西：**租户上下文与业务写在同一个事务里**。
 * 如果把 `SET LOCAL` 放到事务外（普通 `SET`），连接复用时会把 A 租户的上下文
 * 带进 B 租户的查询里，而 RLS 会**照着这个错误的租户过滤**——
 * 于是 B 租户读到 A 租户的数据，**且不报任何错**（C-64：RLS 对不可见行是静默过滤）。
 */

import type { Pool, PoolClient } from "pg";

import type { TenantId } from "./scope";

export type { TenantId };

/**
 * 事务选项。
 *
 * `tenantId` 的类型是 `TenantId | null | undefined`——**三态**：
 * 传 `TenantId` 表示限定租户；传 `null` 表示**明确**的跨租户操作；
 * **不传**（`undefined`）表示"还没决定"，会被直接拒绝。
 */
export interface TransactionOptions {
  /** 租户上下文；`null` = 明确的跨租户操作；`undefined` = 未提供（拒绝）。 */
  readonly tenantId?: TenantId | null;
  /** 隔离级别；缺省为 PostgreSQL 默认的 `READ COMMITTED`。 */
  readonly isolation?: "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE";
}

/** 租户上下文缺失时的错误类型。 */
export class TenantContextMissingError extends Error {
  constructor() {
    super("缺少租户上下文：所有仓储操作都必须在 RequestContext 内执行（C-10）");
    this.name = "TenantContextMissingError";
  }
}

/**
 * 在事务中执行一段逻辑，并在事务内设置租户上下文。
 *
 * 租户变量的作用域**只覆盖当前事务**——事务结束自动失效，
 * 因此连接归还连接池时不会残留上一个租户的上下文。
 */
export async function withTenantTransaction<T>(
  pool: Pool,
  options: TransactionOptions,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (options.tenantId === undefined) {
    throw new TenantContextMissingError();
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (options.tenantId !== null) {
      // 必须用 `set_config` 而不是 `SET LOCAL app.tenant_id = $1`：
      // PostgreSQL 的 `SET` 是 utility 语句，**不接受参数占位符**，
      // 写成 `SET LOCAL ... = $1` 会直接报语法错误。
      // `set_config(name, value, is_local=true)` 是等价的"事务内设置"语义。
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [options.tenantId]);
    }
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * 在**明确的跨租户**事务里执行一段逻辑。
 *
 * 与 `withTenantTransaction(pool, { tenantId: null }, …)` 等价，但**读起来不一样**：
 * 跨租户是一个需要被看见的决定，不该藏在 `tenantId: null` 里。
 *
 * ## 使用约束
 *
 * 跨租户事务**只允许只读**。它是给"枚举租户"这类场景用的
 * （ADR-0018 决策 7：告警引擎先跨租户只读枚举 `tenants`，再逐租户开独立事务）。
 * 跨租户**写**会让 RLS 完全失效——RLS 的过滤依据就是 `app.tenant_id`，
 * 没有它就没有任何行级兜底。
 */
export async function withCrossTenantTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return withTenantTransaction(pool, { tenantId: null }, fn);
}

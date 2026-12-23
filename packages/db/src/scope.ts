/**
 * 租户作用域的类型定义。
 *
 * ## 为什么把"租户"单独拎成一个文件
 *
 * 数据访问层的每一处 SQL 都要回答同一个问题：**这次操作属于哪个租户**。
 * 答案只有三种：
 *
 *   ① 某个具体租户 —— `TenantId`（绝大多数情况）；
 *   ② 明确的跨租户 —— `null`（运维枚举、告警引擎的租户枚举，见 ADR-0018 决策 7）；
 *   ③ **没有** —— `undefined`。
 *
 * 第 ③ 种必须**单独可表达**，因为它是**错误**而不是"跨租户"：
 * 忘记传租户上下文，与"明确地要跨租户"是两件完全不同的事。
 * 早先把两者都表达成 `null` 时，"忘记传"会静默变成一次跨租户操作——
 * 那正是 C-10 要防的事（应用层归属校验 + RLS 兜底被绕过）。
 *
 * 所以本包把三态分开：`TenantScope = TenantId | null` 表示**已经决定**的作用域，
 * 而 `undefined` 表示**还没决定**，由 `withTenantTransaction` 直接拒绝。
 */

/** 租户 ID（`tn_` + 26 位 ULID，见术语表 §7）。 */
export type TenantId = string;

/**
 * 已经**决定**的租户作用域。
 *
 * - `TenantId`：限定在某个租户内（默认，必须显式传）；
 * - `null`：**明确**的跨租户操作（跨租户只读枚举、平台级运维）。
 */
export type TenantScope = TenantId | null;

/**
 * 最小租户上下文：**只要能拿出 `tenant_id` 就行**。
 *
 * 数据访问层需要的是**租户标识**，不是**权限信息**——它不该知道调用方是谁、
 * 有哪些角色。写成结构化的最小接口后，`@agentvisor/tenancy` 的 `RequestContext`
 * 在**结构上**满足本接口，于是仓储基类可以在不反向依赖 tenancy 的前提下
 * 直接接受 `RequestContext`（否则会形成包循环）。
 */
export interface TenantScoped {
  readonly tenant_id: TenantId;
}

/**
 * 认证主体解析端口（接口层）。
 *
 * 端口形状是"给请求头，返回已认证主体"，因为**认证是传输层的事**：
 * JWT 在 `Authorization` 头里、Agent Key 在 `X-Agent-Key` 头里，
 * 它们的解析规则也写在 auth-security §1.1 / §3。
 *
 * 实现见 `apps/api/src/infrastructure/identity/`：
 *   - `JwtPrincipalResolver` —— `user` 主体（OIDC JWT + JWKS 验签）；
 *   - `BootstrapKeyPrincipalResolver` —— `agent_bootstrap` 主体（租户级自举凭证）。
 *
 * ## 失败语义
 *
 * 解析失败一律抛 `PlatformError`，码位按 auth-security §10：
 *
 * | 情况                       | 码位            | HTTP |
 * | -------------------------- | --------------- | ---- |
 * | 缺凭证                     | `40002`         | 401  |
 * | 凭证无效 / 验签失败        | `40002`         | 401  |
 * | 凭证已过期                 | `40006`         | 401  |
 * | `X-Agent-Key` 与 `Authorization` 同时出现 | `40002` | 401  |
 * | 凭证类型与 scope 非法组合  | `40008`         | 401  |
 */

import type { AuthenticatedPrincipal } from "../../application/auth/principal";

/**
 * 认证主体解析端口的注入令牌。
 *
 * TS 的 `interface` 在编译期被擦除，**不能**直接当作 NestJS 的注入令牌用
 * （`@Inject(PrincipalResolver)` 会编译成 `undefined`）。
 * 所以这里给一个显式的 Symbol 令牌。
 */
export const PRINCIPAL_RESOLVER = Symbol("AGENTVISOR_PRINCIPAL_RESOLVER");

/** 认证主体解析端口。 */
export interface PrincipalResolver {
  /**
   * 解析请求头里的凭证，返回已认证主体。
   *
   * 解析失败**必须**抛 `PlatformError`（而不是返回 `null`）——
   * "没有主体"和"主体无效"在契约上是不同的码位。
   */
  resolve(headers: Record<string, string | string[] | undefined>): Promise<AuthenticatedPrincipal>;
}

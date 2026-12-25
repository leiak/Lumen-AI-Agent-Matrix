/**
 * 出向认证类型（对应 Manifest `auth.type`，C-27）。
 *
 * ## 为什么它住在 **domain**
 *
 * 这个枚举是**调用目标的一部分**（`InvocationTarget.auth_type`），而
 * `domain` 是依赖链的**最底层**。如果把它定义在 `application` 里，
 * `domain/target.ts` 就得反向 import `application`——**层次被倒置**。
 *
 * 所以：**形状住 domain，端口住 application**。
 * `application/outbound-credential.ts` 从这里取类型，不在这里重新定义。
 */
export type OutboundAuthType = "api_key" | "oauth2" | "mtls" | "none";

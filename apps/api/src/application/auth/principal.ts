/**
 * 认证主体（已认证的调用方）。
 *
 * 契约依据：`docs/security/auth-security.md` §1 的五类主体。
 *
 * 本文件只描述**认证之后**的调用方身份，是纯数据、不含任何传输层概念
 * （不涉及请求头、不涉及 JWT、不涉及数据库）。
 *
 * ## 与 RBAC 的关系（RP-03）
 *
 * `principal_type` 决定后续走哪条授权路径：
 *
 * | principal_type    | 授权路径                                        |
 * | ----------------- | ----------------------------------------------- |
 * | `user`            | **走 RBAC**：角色从 `project_members` 读（AS-11） |
 * | `agent`           | 走凭据鉴权：**不做** RBAC                         |
 * | `agent_bootstrap` | 走凭据鉴权：**不做** RBAC                         |
 * | `internal`        | 走凭据鉴权                                       |
 * | `platform`        | 走凭据鉴权                                       |
 *
 * 之所以只有 `user` 走 RBAC：其余主体的权限来自**它们持有的那把凭证**
 * （Agent Key 绑定到具体智能体，bootstrap key 绑定到租户），
 * 再叠加一层角色判定等于给同一件事判两次，且会引入"角色表能覆盖凭证范围"的漏洞。
 */

import type { PrincipalType, TenantId } from "@agentvisor/tenancy";

/** 已通过认证的调用方。 */
export interface AuthenticatedPrincipal {
  /** 认证主体类型（C-04 的五类）。 */
  readonly principal_type: PrincipalType;
  /**
   * 主体标识。
   *
   * - `user`：OIDC `sub`；
   * - `agent`：被绑定到的 `agent_id`；
   * - `agent_bootstrap`：**凭证 id**（不是租户 id——租户在 `tenant_id` 字段里）。
   */
  readonly subject: string;
  /** 租户上下文来源：JWT 的 `tenant_id` claim 或**反查凭证得到的租户**。 */
  readonly tenant_id: TenantId;
  /** 智能体主体绑定的 agent_id；其余主体为 `undefined`。 */
  readonly agent_id: string | undefined;
  /** 凭证 id（bootstrap / agent 主体有，用户主体没有）。 */
  readonly credential_id: string | undefined;
}

/**
 * 自举凭证的**签发端口**（Port）。
 *
 * 契约依据：`docs/security/auth-security.md` §5.4.1（发放流程）、
 * `docs/security/secrets-config.md` §4.3、规则 AS-14 / AS-22 / AS-30。
 *
 * ## 与智能体级 Agent Key 的差别
 *
 * 签发器干的活完全一样（生成随机密钥 → argon2id 哈希 → HMAC 反查值 → 前缀），
 * 差别只在**参数**：自举凭证没有 `agent_id`（作用域是租户，AS-29），
 * 有效期也**不是**签发器决定的——它由用例层按 `AUTH_BOOTSTRAP_KEY_TTL_SEC`
 * 算好之后**传进来**（AS-30：有效期由服务端定死，签发器不接受"延长"的输入）。
 *
 * ## 明文只在这里存在一次
 *
 * 返回的 `key` 由用例原样放进签发响应，之后既不落库，也不进日志，
 * 更不进审计详情（ADR-0006 §29 / ES-61）。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 签发请求。 */
export interface BootstrapCredentialIssueRequest {
  /**
   * 到期时刻（ISO 8601）。
   *
   * 由**用例层**算好后传入——签发器不接受"无期限"，也不接受调用方指定的时刻。
   */
  readonly expires_at: string;
}

/** 签发结果。 */
export interface IssuedBootstrapCredential {
  readonly credential_id: string;
  /** 明文，**仅此一次**。 */
  readonly key: string;
  /** 展示用前缀。 */
  readonly key_prefix: string;
  /** argon2id 哈希（盐随机，只用于校验）。 */
  readonly key_hash: string;
  /** HMAC-SHA256(pepper, 明文)，确定性反查值。 */
  readonly key_lookup: string;
  /** 到期时刻（与请求一致，原样回传）。 */
  readonly expires_at: string;
}

/** 自举凭证签发端口。 */
export interface BootstrapCredentialIssuer {
  issue(
    ctx: RequestContext,
    request: BootstrapCredentialIssueRequest,
  ): Promise<IssuedBootstrapCredential>;
}

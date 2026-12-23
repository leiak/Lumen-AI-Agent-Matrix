/**
 * 入向 Agent Key 的签发端口。
 *
 * 方向（C-69）：**入向** = 智能体 → 平台。智能体持有明文，平台侧只存
 * `key_hash`（argon2id 校验用）+ `key_lookup`（HMAC 反查用）+ `key_prefix`（展示用）。
 *
 * **明文只在本进程内存里存在一次**，由用例原样回传给智能体；
 * 既不落库，也不进日志，更不进审计详情（ADR-0006 §29）。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 签发结果。 */
export interface IssuedInboundCredential {
  readonly credential_id: string;
  readonly type: "api_key";
  /** **明文**，仅本次返回。 */
  readonly key: string;
  /** 展示用前缀（如 `ak_live_ab12`）。 */
  readonly key_prefix: string;
  /** argon2id 哈希（盐随机）。 */
  readonly key_hash: string;
  /** HMAC-SHA256(pepper, key)，确定性反查值。 */
  readonly key_lookup: string;
  readonly expires_at: string | undefined;
}

/** 签发请求。 */
export interface InboundCredentialIssueRequest {
  /** 归属的智能体 ID。 */
  readonly agent_id: string;
  /**
   * 有效期（秒）。仅当 `expires_at` 缺省时生效；`≤ 0` 取平台默认
   * （`AUTH_AGENT_KEY_TTL_SEC`）。
   */
  readonly ttlSeconds: number;
  /**
   * 显式到期时刻。
   *
   * - 缺省（`undefined`）→ 按 `ttlSeconds` 推导；
   * - `null` → **永不过期**（`expires_at` 为空）。
   *
   * 轮换入向凭证时用它**继承**旧凭证的有效期——轮换既不得延长也不得缩短寿命。
   */
  readonly expires_at?: string | null;
}

/** 入向凭证签发端口。 */
export interface InboundCredentialIssuer {
  /**
   * 签发一把新的入向 Agent Key。
   *
   * @param agentId 归属的智能体 ID
   * @param ttlSeconds 有效期（秒）；缺省取平台默认
   */
  issue(
    ctx: RequestContext,
    input: InboundCredentialIssueRequest,
  ): Promise<IssuedInboundCredential>;
}

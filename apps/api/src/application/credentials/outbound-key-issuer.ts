/**
 * 出向密钥签发端口（Port）。
 *
 * 契约依据：`docs/security/auth-security.md` §9（明文可见边界）、
 * `docs/security/secrets-config.md` §4.3（出向永不存明文）。
 *
 * ## 明文只在这里存在一次
 *
 * 签发出来的 `key` 由用例原样放进**创建 / 轮换响应**，之后既不落库、
 * 也不进日志、更不进审计详情（ADR-0006 §29 / ES-61）。
 */

/** 签发出的一把出向密钥。 */
export interface IssuedOutboundKey {
  /** 明文密钥（**仅此一次**可见）。 */
  readonly key: string;
  /** 展示用前缀（如 `sk_live_ab12`）——落库、审计、列表里出现的只有它。 */
  readonly key_prefix: string;
}

/** 出向密钥签发端口。 */
export interface OutboundKeyIssuer {
  /** 签发一把新的出向密钥。 */
  issue(): Promise<IssuedOutboundKey>;
}

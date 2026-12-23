/**
 * 入向凭证反查端口。
 *
 * ## 为什么这个端口**没有** `ctx: RequestContext`
 *
 * 这是全平台**唯一**一个必须"在不知道租户的前提下"读业务表的场景：
 *
 * - `user` 主体：租户来自 JWT 的 `tenant_id` claim（**签名背书**），可以先设租户上下文；
 * - `agent` / `agent_bootstrap` 主体：租户来自**反查凭证得到的行**（auth-security §3）。
 *   在查到那一行之前，平台手里**根本没有** `tenant_id`。
 *
 * 而统一 RLS 策略 `tenant_id = current_setting('app.tenant_id', true)` 在未设置租户上下文时
 * **匹配不到任何行**（fail-closed，tenancy-isolation §R-03），
 * 于是"按 key 反查凭证"这一步会被挡死。
 *
 * 解法是 DDL 里给 `agent_credentials_inbound` 开的**一条只对 SELECT 生效**的例外策略
 * （`p_agent_credentials_inbound_lookup`）：条件是
 * `key_lookup = current_setting('app.key_lookup', true)`——
 * **必须出示那一把 key 本身**才能命中这一行，且写操作完全不受影响。
 *
 * 因此本端口的实现：
 *   ① 不设置 `app.tenant_id`（设了反而查不到——租户未知）；
 *   ② 设置 `app.key_lookup` 为出示 key 的 HMAC；
 *   ③ 只查 `key_lookup` 命中、且 `status='active'`、未过期的那一行。
 *
 * **它不是"跨租户查询"**：能查到哪一行，完全由调用方出示的 key 决定。
 * 拿不到别人的 key，就构造不出匹配的 `key_lookup`。
 */

/** 入向凭证行的只读投影。 */
export interface InboundCredentialRecord {
  readonly id: string;
  readonly tenant_id: string;
  /** 智能体级凭证才有；bootstrap 凭证为 `undefined`。 */
  readonly agent_id: string | undefined;
  readonly type: "api_key" | "mtls" | "bootstrap";
  readonly scope: "agent" | "tenant";
  readonly status: "active" | "revoked" | "expired";
  /** argon2id 哈希（只用于校验，不可反查）。 */
  readonly key_hash: string;
  /** HMAC-SHA256(pepper, key)（确定性，可索引——反查与快速比对都用它）。 */
  readonly key_lookup: string;
  /** 展示用前缀。 */
  readonly key_prefix: string;
  /** 到期时刻（ISO 字符串）；无过期时间为 `undefined`。 */
  readonly expires_at: string | undefined;
}

/** 入向凭证反查端口。 */
export interface InboundCredentialStore {
  /**
   * 按**出示的明文 key** 反查凭证行。
   *
   * 返回 `null` 表示"这把 key 从来不存在"（`details.reason = not_found`）。
   *
   * **已吊销 / 已过期 / 类型非法组合的行照样返回**，由调用方判定原因——
   * 因为 auth-security §3 要求 `details.reason ∈ {not_found, revoked, expired, malformed}`
   * 四种原因**可区分**。把它们在存储层就抹平，就再也说不出"到底是哪一种"了。
   *
   * > 副作用提示：调用方**必须**在拿到行之后做密码学校验（argon2id）。
   > 只有校验通过才允许把 `status` / `expires_at` 告诉调用方，
   > 否则就成了"凭证状态探测 oracle"（凭一把猜的 key 就能问出某把 key 是否被吊销）。
   */
  findByPresentedKey(plaintext: string): Promise<InboundCredentialRecord | null>;
}

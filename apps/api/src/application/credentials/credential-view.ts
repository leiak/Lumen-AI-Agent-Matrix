/**
 * 凭证的**对外视图**（跨方向统一形状）。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `components.schemas.Credential`
 * （字段名恒为 `id`，不是 `credential_id`）、`docs/platform/console-views.md` §5.5。
 *
 * ## 这个类型为什么"只能长这样"
 *
 * 它是**唯一**会被序列化给调用方的凭证形状，所以它的字段集就是一道**白名单**：
 * 只有展示需要的字段在这里，其余（`key_hash` / `key_lookup` / `ciphertext` /
 * `kek_id` / `secret_ref`）**永远不出现**。
 *
 * 规则 AS-22 / CV-15：明文只在创建 / 轮换响应里出现一次；列表永不携带明文。
 */

/** 凭证方向。 */
export type CredentialDirection = "inbound" | "outbound";

/** 凭证视图。 */
export interface CredentialView {
  /** 凭证 ID。字段名是 `id`——与 openapi `Credential` schema 恒定一致。 */
  readonly id: string;
  readonly agent_id: string;
  readonly direction: CredentialDirection;
  readonly type: string;
  /** 展示用前缀（如 `ak_live_ab12` / `sk_live_ab12`）。 */
  readonly key_prefix: string;
  readonly status: string;
  readonly expires_at: string | undefined;
  readonly last_used_at: string | undefined;
  readonly created_at: string;
}

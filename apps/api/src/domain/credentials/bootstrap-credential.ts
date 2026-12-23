/**
 * 自举凭证（bootstrap credential）的领域规则。
 *
 * 契约依据：
 *   - `docs/security/auth-security.md` §5.4（bootstrap key）、§5.4.1（发放流程）；
 *   - `docs/security/secrets-config.md` §4.3（入向凭证的存储集合含 `bootstrap`）；
 *   - 规则 AS-29（作用面是租户）、AS-30（有效期服务端定死）、AS-31（无双活窗口）、
 *     AS-32（吊销不级联）；C-83（发放流程的裁决）。
 *
 * ## 自举凭证是什么
 *
 * 一把**租户级**的共享密钥，用于在租户下**还没有任何已注册智能体**时完成首次注册。
 * 它与智能体级 Agent Key 的差别只有三处，其余（存储表、哈希方式、请求头）完全一致：
 *
 * | 维度           | 智能体级 Agent Key   | 自举凭证                |
 * | -------------- | -------------------- | ----------------------- |
 * | 作用域         | `scope='agent'`      | `scope='tenant'`（AS-29）|
 * | `agent_id`     | 指向某个智能体       | **为空**                |
 * | 有效期         | 可继承 / 可指定      | **服务端定死**（AS-30） |
 * | 吊销是否立即   | 立即（AS-31 同理）   | 立即（AS-31）           |
 * | 双活窗口       | 有（AS-21）          | **没有**（AS-31）       |
 *
 * ## 为什么有效期由服务端定死
 *
 * bootstrap key 是一把**共享**密钥：它会被交给 CI 流水线、交给外包开发者、
 * 抄进工单。一旦允许调用方自选寿命，"24 小时后自动失效"这条兜底就形同虚设。
 * 因此调用方**只能要更早的到期时刻**，不能延长（AS-30）。
 *
 * 注意"更早"包含**早于当前时刻**——那种请求会被接受，落库后凭证一出生就已过期。
 * 这不是 bug 而是规则的直接推论：AS-30 只拒绝"延长"，没有拒绝"更早"。
 * 提前作废一把共享密钥是调用方**自己**想要的效果（签发即焚）。
 *
 * 本文件属于 `domain` 层：纯 TypeScript，不含 SQL、不含 NestJS 装饰器。
 */

import { effectiveInboundStatus, type InboundCredentialStatus } from "./inbound-credential";

/** 自举凭证的类型（DDL `agent_credentials_inbound.type`）。 */
export const BOOTSTRAP_CREDENTIAL_TYPE = "bootstrap" as const;

/** 自举凭证的作用域（DDL `agent_credentials_inbound.scope`）。恒为 `tenant`。 */
export const BOOTSTRAP_CREDENTIAL_SCOPE = "tenant" as const;

/** 自举凭证的生效状态。与智能体级入向凭证**共用**同一组状态值。 */
export type BootstrapCredentialStatus = InboundCredentialStatus;

/** 自举凭证的状态投影。 */
export interface BootstrapCredentialState {
  /** 库里的状态列。 */
  readonly status: BootstrapCredentialStatus;
  /** 有效期（ISO 8601）。自举凭证**恒有**有效期（AS-30 服务端定死）。 */
  readonly expires_at?: string | undefined;
}

/** 有效期解析失败的原因。 */
export type BootstrapExpiryRejection = "invalid_timestamp" | "exceeds_max_ttl";

/** 有效期解析结果。 */
export type BootstrapExpiryResolution =
  | { readonly ok: true; readonly expires_at: string }
  | { readonly ok: false; readonly reason: BootstrapExpiryRejection };

/**
 * 解析自举凭证的到期时刻（AS-30）。
 *
 * - **不指定** → 服务端上限：`now + maxTtlSeconds`；
 * - **指定且更早** → 采用调用方给的值；
 * - **指定且更晚** → 拒绝（`exceeds_max_ttl`）；
 * - **不是合法时间戳** → 拒绝（`invalid_timestamp`）。
 *
 * `maxTtlSeconds` 来自 `AUTH_BOOTSTRAP_KEY_TTL_SEC`。它**不是用户输入**，
 * 取到非法值属于配置错误，因此直接抛错而不是静默纠正（CF-02 fail fast）。
 */
export function resolveBootstrapExpiry(input: {
  readonly now: Date;
  readonly requestedExpiresAt?: string | undefined;
  readonly maxTtlSeconds: number;
}): BootstrapExpiryResolution {
  if (!Number.isInteger(input.maxTtlSeconds) || input.maxTtlSeconds < 1) {
    throw new Error(
      "AUTH_BOOTSTRAP_KEY_TTL_SEC 必须是 ≥ 1 的整数（自举凭证的有效期上限，见 docs/operations/config-env.md §9）",
    );
  }

  const deadline = new Date(input.now.getTime() + input.maxTtlSeconds * 1000);

  if (input.requestedExpiresAt === undefined) {
    return { ok: true, expires_at: deadline.toISOString() };
  }

  const parsed = Date.parse(input.requestedExpiresAt);
  if (Number.isNaN(parsed)) {
    return { ok: false, reason: "invalid_timestamp" };
  }

  const requested = new Date(parsed);
  if (requested.getTime() > deadline.getTime()) {
    return { ok: false, reason: "exceeds_max_ttl" };
  }

  return { ok: true, expires_at: requested.toISOString() };
}

/**
 * 判定**生效状态**：`status` + `expires_at` 一起算。
 *
 * 与智能体级入向凭证**完全同构**（同一套状态值、同一套惰性过期判定），
 * 因此直接复用领域层的 `effectiveInboundStatus`，避免两份判定逻辑各自漂移。
 */
export function effectiveBootstrapStatus(
  state: BootstrapCredentialState,
  now: Date,
): BootstrapCredentialStatus {
  return effectiveInboundStatus(state, now);
}

/** 吊销迁移判定结果。 */
export interface BootstrapRevokeTransition {
  /**
   * 是否是**幂等命中**（目标态已达成，不需要写库、不需要写审计）。
   *
   * 对应不变量 I-19：已吊销 / 已过期都是幂等 no-op。
   */
  readonly idempotent: boolean;
  /** 当前生效状态。 */
  readonly current_status: BootstrapCredentialStatus;
  /** 动作完成后的状态。幂等命中时**保持当前状态**（过期不会被改写成 revoked）。 */
  readonly target_status: BootstrapCredentialStatus;
}

/**
 * 判定一次吊销的迁移结果（AS-31：立即生效，无双活窗口）。
 *
 * - `active` → 可吊销，目标态 `revoked`；
 * - `revoked` / `expired` → **幂等命中**（不写库、不写审计）。
 *
 * 已过期的凭证**不会被改写成 `revoked`**——它的真实状态就是"过期"，
 * 改写会让"为什么它不再可用"这个问题失去答案。
 */
export function resolveBootstrapRevokeTransition(
  state: BootstrapCredentialState,
  now: Date,
): BootstrapRevokeTransition {
  const current = effectiveBootstrapStatus(state, now);
  const idempotent = current !== "active";
  return {
    idempotent,
    current_status: current,
    target_status: idempotent ? current : "revoked",
  };
}

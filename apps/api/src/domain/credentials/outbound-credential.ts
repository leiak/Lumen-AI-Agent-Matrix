/**
 * 出向凭证（平台 → 智能体）的状态机。
 *
 * 契约依据：
 *   - `docs/security/auth-security.md` §6（出向凭证 = 信封加密）、§8（轮换与双活窗口）；
 *   - `docs/security/secrets-config.md` §4.3（两张凭证表）、§5（轮换）；
 *   - `docs/domain/state-machines.md`（期望态 / 观测态二分）。
 *
 * ## 与入向的根本区别
 *
 * | 方向       | 持有方   | 存储           | 轮换时旧凭证         |
 * | ---------- | -------- | -------------- | -------------------- |
 * | 入向       | 智能体   | argon2id 哈希  | **保留双活窗口**     |
 * | 出向（本文件） | 平台     | 信封密文 + kek | **立即作废**（SC-22） |
 *
 * 规则 SC-22：双活窗口只对入向有实际意义——出向凭证由平台自己持有，
 * 平台不需要兼容"旧版智能体"，所以轮换时旧密文**立即**失效。
 * 这条区别必须落在代码里，不能靠文档提醒。
 *
 * ## 过期是**惰性**判定的
 *
 * `agent_credentials_outbound.status` 只有 `active` / `revoked` / `expired` 三态，
 * 但"过期"这件事取决于**当前时刻**。因此本模块不读 `status` 单列，
 * 而是读 `status` + `expires_at` 一起算出**生效状态**
 * （`effectiveOutboundStatus`）：`active` 且已过有效期 → `expired`。
 *
 * 这样"双活窗口结束后旧凭证自动失效"不需要后台作业去扫表改状态：
 * 判定时自然收敛。库里的 `status` 列落后于现实是**安全方向**
 * （落后 = 仍然算有效？不——本模块以 `expires_at` 为准，宁可早判过期）。
 *
 * ## 非法输入 fail-closed
 *
 * `expires_at` 解析失败时按**已过期**处理：宁可拒绝使用一把状态不明的凭证，
 * 也不能因为一次解析失败就放行它。
 *
 * 本文件属于 `domain` 层：纯 TypeScript，不含 SQL、不含 NestJS 装饰器。
 */

/** 出向凭证的期望态。 */
export type OutboundCredentialStatus = "active" | "revoked" | "expired";

/**
 * 出向凭证类型（AS-17：出向 ∈ `{api_key, oauth2, mtls}`；`bootstrap` 是入向独有的）。
 */
export type OutboundCredentialType = "api_key" | "oauth2" | "mtls";

/** 管理动作。 */
export type OutboundCredentialAction = "rotate" | "revoke";

/** 出向凭证的状态投影。 */
export interface OutboundCredentialState {
  /** 库里的状态列。 */
  readonly status: OutboundCredentialStatus;
  /** 有效期（ISO 8601）。缺省 = 永不过期。 */
  readonly expires_at?: string | undefined;
}

/** 迁移判定结果。 */
export interface OutboundCredentialTransition {
  /** 是否允许执行该动作。 */
  readonly allowed: boolean;
  /** 是否是**幂等命中**（目标态已达成，不需要写库、不需要写审计）。 */
  readonly idempotent: boolean;
  /** 当前生效状态。 */
  readonly current_status: OutboundCredentialStatus;
  /**
   * 动作完成后的状态。
   *
   * 对 `rotate` 而言指的是**旧凭证**的状态——轮换后旧凭证立即作废（SC-22）。
   * 新凭证的状态恒为 `active`，由用例负责。
   */
  readonly target_status: OutboundCredentialStatus;
  /** 尝试执行的动作（错误详情里回显，调用方不必再查文档）。 */
  readonly attempted_action: OutboundCredentialAction;
  /** 当前状态下可用的动作。 */
  readonly allowed_actions: readonly OutboundCredentialAction[];
}

/**
 * 判定**生效状态**：`status` + `expires_at` 一起算。
 *
 * `expires_at` 解析失败 → 按已过期处理（fail-closed）。
 */
export function effectiveOutboundStatus(
  state: OutboundCredentialState,
  now: Date,
): OutboundCredentialStatus {
  if (state.status !== "active") {
    return state.status;
  }
  if (state.expires_at === undefined) {
    return "active";
  }
  const expiresAt = Date.parse(state.expires_at);
  if (Number.isNaN(expiresAt)) {
    return "expired";
  }
  return expiresAt <= now.getTime() ? "expired" : "active";
}

/** 当前生效状态下可用的动作。 */
export function allowedOutboundActions(
  state: OutboundCredentialState,
  now: Date,
): readonly OutboundCredentialAction[] {
  return effectiveOutboundStatus(state, now) === "active" ? ["rotate", "revoke"] : [];
}

/**
 * 判定一次管理动作的迁移结果。
 *
 * - `rotate`：只允许在 `active` 上执行；旧凭证立即作废（SC-22）。
 * - `revoke`：目标是 `revoked`；已吊销 / 已过期都是**幂等命中**
 *   （I-19：目标态已达成 → 不写库、不写审计）。
 */
export function resolveOutboundCredentialTransition(
  state: OutboundCredentialState,
  action: OutboundCredentialAction,
  now: Date,
): OutboundCredentialTransition {
  const current = effectiveOutboundStatus(state, now);
  const allowedActions = current === "active" ? (["rotate", "revoke"] as const) : [];

  if (action === "rotate") {
    return {
      allowed: current === "active",
      idempotent: false,
      current_status: current,
      target_status: "revoked",
      attempted_action: action,
      allowed_actions: allowedActions,
    };
  }

  // revoke：已吊销 / 已过期都是幂等 no-op。
  return {
    allowed: true,
    idempotent: current !== "active",
    current_status: current,
    target_status: current === "active" ? "revoked" : current,
    attempted_action: action,
    allowed_actions: allowedActions,
  };
}

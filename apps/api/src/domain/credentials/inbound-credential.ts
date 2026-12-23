/**
 * 入向凭证（智能体 → 平台）的状态机与双活窗口计算。
 *
 * 契约依据：
 *   - `docs/security/auth-security.md` §5（Agent Key 生命周期）、§8（轮换与双活窗口）；
 *   - `docs/security/secrets-config.md` §5（轮换与双活窗口）；
 *   - 规则 AS-21（窗口 = `AUTH_CREDENTIAL_GRACE_MULTIPLIER` × `heartbeat_interval_sec`）。
 *
 * ## 与出向的根本区别
 *
 * | 方向       | 持有方 | 存储          | 轮换时旧凭证               |
 * | ---------- | ------ | ------------- | -------------------------- |
 * | 入向（本文件） | 智能体 | argon2id 哈希 | **保留双活窗口**（新旧均有效） |
 * | 出向       | 平台   | 信封密文 + kek | **立即作废**（SC-22）       |
 *
 * 双活窗口只对入向有实际意义：智能体持有密钥，换钥需要时间，
 * 窗口内新旧**均有效**；窗口结束旧凭证自动失效。
 *
 * ## 双活窗口怎么落到数据上
 *
 * `agent_credentials_inbound` 的 `status` 只有 `active` / `revoked` / `expired` 三态，
 * 而"窗口什么时候结束"是一个**时刻**而不是一个状态。因此本模块**不新增状态**，
 * 而是把旧凭证的 `expires_at` **缩短**到窗口截止时刻：
 *
 * ```text
 * 旧凭证.expires_at := min(原 expires_at, grace_until)
 * ```
 *
 * 之后旧凭证在窗口内仍是 `active`（`expires_at` 未到），
 * 窗口过后 `expires_at` 已过 → 生效状态惰性收敛为 `expired`。
 * 这正是 auth-security §5.2 规定的"到期判定在读取时按 `expires_at` 实时计算"，
 * 因此**不需要**后台作业去扫表改状态。
 *
 * ## 过期是**惰性**判定的
 *
 * 与出向一致：生效状态由 `status` + `expires_at` 一起算出，
 * `expires_at` 解析失败时按**已过期**处理（fail-closed）。
 *
 * 本文件属于 `domain` 层：纯 TypeScript，不含 SQL、不含 NestJS 装饰器。
 */

/** 入向凭证的期望态。 */
export type InboundCredentialStatus = "active" | "revoked" | "expired";

/**
 * 入向凭证类型（DDL `agent_credentials_inbound.type`）。
 *
 * `bootstrap` 是**租户级**的（`scope='tenant'`、`agent_id` 必须为空），
 * 不由本文件的状态机处理——它走的是自举链路（auth-security §5.4）。
 */
export type InboundCredentialType = "api_key" | "mtls" | "bootstrap";

/** 管理动作。 */
export type InboundCredentialAction = "rotate" | "revoke";

/** 入向凭证的状态投影。 */
export interface InboundCredentialState {
  /** 库里的状态列。 */
  readonly status: InboundCredentialStatus;
  /** 有效期（ISO 8601）。缺省 = 永不过期。 */
  readonly expires_at?: string | undefined;
}

/** 迁移判定结果。 */
export interface InboundCredentialTransition {
  /** 是否允许执行该动作。 */
  readonly allowed: boolean;
  /** 是否是**幂等命中**（目标态已达成，不需要写库、不需要写审计）。 */
  readonly idempotent: boolean;
  /** 当前生效状态。 */
  readonly current_status: InboundCredentialStatus;
  /**
   * 动作完成后的状态。
   *
   * 对 `rotate` 而言指的是**旧凭证**的状态——入向轮换后旧凭证在双活窗口内
   * **保持 `active`**（窗口结束后按 `expires_at` 惰性收敛为 `expired`）。
   * 新凭证的状态恒为 `active`，由用例负责。
   */
  readonly target_status: InboundCredentialStatus;
  /** 尝试执行的动作（错误详情里回显，调用方不必再查文档）。 */
  readonly attempted_action: InboundCredentialAction;
  /** 当前状态下可用的动作。 */
  readonly allowed_actions: readonly InboundCredentialAction[];
}

/**
 * 判定**生效状态**：`status` + `expires_at` 一起算。
 *
 * `expires_at` 解析失败 → 按已过期处理（fail-closed）。
 */
export function effectiveInboundStatus(
  state: InboundCredentialState,
  now: Date,
): InboundCredentialStatus {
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
export function allowedInboundActions(
  state: InboundCredentialState,
  now: Date,
): readonly InboundCredentialAction[] {
  return effectiveInboundStatus(state, now) === "active" ? ["rotate", "revoke"] : [];
}

/**
 * 判定一次管理动作的迁移结果。
 *
 * - `rotate`：只允许在 `active` 上执行；旧凭证**保持 `active`**（双活窗口内新旧均有效）。
 *   轮换**永远不是幂等命中**——它每次都产生一把新密钥。
 * - `revoke`：目标是 `revoked`，**立即生效**（不等双活窗口，泄漏应急用）；
 *   已吊销 / 已过期都是**幂等命中**（I-19：目标态已达成 → 不写库、不写审计）。
 */
export function resolveInboundCredentialTransition(
  state: InboundCredentialState,
  action: InboundCredentialAction,
  now: Date,
): InboundCredentialTransition {
  const current = effectiveInboundStatus(state, now);
  const allowedActions = current === "active" ? (["rotate", "revoke"] as const) : [];

  if (action === "rotate") {
    return {
      allowed: current === "active",
      idempotent: false,
      current_status: current,
      // 允许轮换时旧凭证在双活窗口内**保持 active**；
      // 不允许轮换时凭证维持原状（`target_status = current_status`）。
      target_status: current === "active" ? "active" : current,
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

/** 双活窗口。 */
export interface InboundGraceWindow {
  /** 窗口截止时刻（ISO 8601）。 */
  readonly grace_until: string;
  /** 窗口长度（秒）。`0` = 无窗口，旧凭证立即失效。 */
  readonly grace_seconds: number;
}

/**
 * 计算双活窗口。
 *
 * `grace_seconds = multiplier × heartbeatIntervalSec`（AS-21，倍数取自
 * `AUTH_CREDENTIAL_GRACE_MULTIPLIER`，不硬编码）。
 *
 * `heartbeatIntervalSec === null` 表示**该智能体没有活跃版本**——
 * 没有正在运行的心跳，也就没什么需要保护的窗口，此时窗口为 `0`，
 * 旧凭证**立即失效**。这是 fail-closed 方向：宁可旧凭证早死，
 * 也不给一个"状态不明"的智能体留一条活路。
 *
 * 倍数与心跳间隔都是**平台配置 / Manifest 事实**，不是用户输入；
 * 取到非法值属于程序错误，因此直接抛错而不是静默纠正。
 */
export function computeInboundGraceWindow(input: {
  readonly now: Date;
  readonly heartbeatIntervalSec: number | null;
  readonly multiplier: number;
}): InboundGraceWindow {
  if (!Number.isInteger(input.multiplier) || input.multiplier < 1) {
    throw new Error("双活窗口倍数必须是 ≥ 1 的整数（AUTH_CREDENTIAL_GRACE_MULTIPLIER）。");
  }
  if (input.heartbeatIntervalSec === null) {
    return { grace_until: input.now.toISOString(), grace_seconds: 0 };
  }
  if (!Number.isInteger(input.heartbeatIntervalSec) || input.heartbeatIntervalSec < 1) {
    throw new Error("心跳间隔必须是 ≥ 1 的整数（Manifest health.heartbeat_interval_sec）。");
  }

  const graceSeconds = input.multiplier * input.heartbeatIntervalSec;
  return {
    grace_until: new Date(input.now.getTime() + graceSeconds * 1000).toISOString(),
    grace_seconds: graceSeconds,
  };
}

/**
 * 双活窗口后旧凭证的**新到期时刻**。
 *
 * 取 `min(原 expires_at, grace_until)`：
 *
 * - 原本没有有效期 → 用窗口截止时刻（旧凭证从此开始倒计时）；
 * - 原本的有效期更早 → 保持更早的那个（**不得延长**旧凭证寿命）；
 * - 原本的有效期无法解析 → 按窗口截止处理（fail-closed：宁可早死，不可多活）。
 */
export function resolveInboundGraceExpiry(
  originalExpiresAt: string | undefined,
  graceUntil: string,
): string {
  if (originalExpiresAt === undefined) {
    return graceUntil;
  }
  const original = Date.parse(originalExpiresAt);
  if (Number.isNaN(original)) {
    return graceUntil;
  }
  const limit = Date.parse(graceUntil);
  return original <= limit ? new Date(original).toISOString() : graceUntil;
}

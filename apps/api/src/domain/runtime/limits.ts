/**
 * 限流 / 配额 / 并发上限判定（领域内核）。
 *
 * **契约依据**：
 *   - `docs/security/rate-quota.md` §2 六个限流维度 D1 ~ D6；
 *   - `docs/security/rate-quota.md` §4.1 速率算法（滑动窗口）、§4.2 配额算法（周期累计）；
 *   - `docs/security/rate-quota.md` §4.3 六种"拒绝"的错误码**不得混用**（RQ-14）；
 *   - `docs/security/rate-quota.md` 规则 RQ-04（智能体自述速率只能收紧）、
 *     RQ-08（项目级覆盖只能收紧）、RQ-12（429 必须带齐四个头）、RQ-14；
 *   - `docs/contracts/error-codes.yaml` `10006` / `40007` / `10007` / `30006`。
 *
 * 本文件是**纯 TypeScript**：不引 NestJS、不引数据库驱动（ES-10）。
 *
 * ## 六个维度分别落在哪个错误码
 *
 * | 维度 | 语义     | 判定形态               | 错误码                       |
 * | ---- | -------- | ---------------------- | ---------------------------- |
 * | D1   | 项目级 QPS       | 滑动窗口速率     | `10006 RATE_LIMITED`（429）  |
 * | D2   | 智能体级 QPS     | 滑动窗口速率     | `10006 RATE_LIMITED`（429）  |
 * | D5   | 每分钟注册次数   | 滑动窗口速率     | `10006 RATE_LIMITED`（429）  |
 * | D6   | 请求体体积       | 体积上限         | `10007 PAYLOAD_TOO_LARGE`（413） |
 * | D3   | 并发 SSE 连接数  | 项目级在途量     | `40007 QUOTA_EXCEEDED`（429） |
 * | D4   | 在途异步任务数   | 项目级在途量     | `40007 QUOTA_EXCEEDED`（429） |
 * | —    | 智能体自身并发   | 智能体在途量     | `30006 AGENT_OVERLOADED`（503） |
 *
 * **D3 / D4 为什么是 `40007` 而不是 `10006` 或 `30006`**（裁决 C-106）：
 * `10006` 的语义是"短窗口**速率**超限"——它的计数对象是单位时间内的请求次数。
 * D3 / D4 的计数对象是"**同时保持**的连接数"与"**在途**的任务数"，是水位而不是速率，
 * 没有滑动窗口可言。而 `40007` 的定义原文就是"长窗口配额（项目级调用量 / 存储 /
 * **任务数**）耗尽"，与 D4 逐字吻合；D3 是同一层级的项目级容量配额。
 * `30006` 的 `details` 必填 `agent_id` / `max_concurrency`，语义是"智能体自己扛不住"
 * （Manifest 声明的 `resources.max_concurrency`），与"项目配额耗尽"不是一回事，
 * 混用会违反 RQ-14。
 *
 * 该裁决需要回写 `docs/security/rate-quota.md` §2 / §4.3 与 `error-codes.yaml`。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

/** 一次限流 / 配额判定的结果。 */
export interface LimitDecision {
  /** 是否放行。 */
  readonly allowed: boolean;
  /** 本次请求计入之后的剩余额度（不适用于体积与并发维度，恒为 0）。 */
  readonly remaining: number;
  /** 窗口重置的 Unix 秒时间戳（不适用于体积与并发维度，恒为 0）。 */
  readonly reset_at: number;
  /** 建议等待秒数（`Retry-After`，恒 ≥ 1）。 */
  readonly retry_after: number;
  /** 被拒绝时的平台错误（放行时为 `undefined`）。 */
  readonly error?: PlatformError;
}

/**
 * 速率判定（滑动窗口，§4.1）。
 *
 * 判定式：`count(INCR) > limit → 拒绝`，即 `used + 1 > limit` 时拒绝。
 * `used` 是**本次请求计入之前**的窗口内计数。
 */
export function evaluateRateLimit(input: {
  /** 计数作用域，如 `project:prj_xxx` / `agent:agt_xxx`（RQ-11：键必须含租户与作用域）。 */
  readonly scope: string;
  readonly limit: number;
  readonly used: number;
  readonly now: Date;
  readonly window_seconds: number;
}): LimitDecision {
  const nowSeconds = Math.floor(input.now.getTime() / 1000);
  const windowKey = Math.floor(nowSeconds / input.window_seconds);
  const reset_at = (windowKey + 1) * input.window_seconds;
  const after = input.used + 1;
  const allowed = after <= input.limit;
  const remaining = Math.max(0, input.limit - after);
  const retry_after = Math.max(1, reset_at - nowSeconds);

  if (allowed) {
    return { allowed: true, remaining, reset_at, retry_after };
  }

  const error = new PlatformError(ERROR_CODES.RATE_LIMITED, "触发速率限制", {
    scope: input.scope,
    limit: input.limit,
    remaining,
    reset_at,
  });
  return { allowed: false, remaining, reset_at, retry_after, error };
}

/**
 * 速率判定（计数端口的 **INCR 口径**）。
 *
 * `counted` 是**本次请求计入之后**的窗口内计数——计数端口（Redis `INCR`）
 * 天然返回这个口径，而 `evaluateRateLimit` 的 `used` 是**计入之前**的计数。
 * 两者差一个"本次请求"，直接混用会**多算一次**：额度 100 的项目实际只能
 * 通过 99 次请求。
 *
 * 判定式在两种口径下完全等价：
 * `counted > limit` ⟺ `used + 1 > limit`。
 */
export function evaluateRateLimitCounted(input: {
  readonly scope: string;
  readonly limit: number;
  /** 计入之后的窗口内计数。 */
  readonly counted: number;
  readonly now: Date;
  readonly window_seconds: number;
}): LimitDecision {
  return evaluateRateLimit({
    scope: input.scope,
    limit: input.limit,
    used: Math.max(0, input.counted - 1),
    now: input.now,
    window_seconds: input.window_seconds,
  });
}

/**
 * 配额 / 在途量判定（§4.2）。
 *
 * 判定式：`used + 1 > limit → 拒绝`。既用于**长窗口配额**（周期累计用量），
 * 也用于**项目级在途量**（D3 并发连接数 / D4 在途任务数）——两者都是
 * "当前水位 vs 上限"的同一形态。
 *
 * @param window 周期标识（配额项，如 `2026-12`；在途量项，如 `in_flight`）。
 * @param reset_at 该额度最早可能恢复的时刻。
 * @param now 计算 `Retry-After` 的基准时刻，缺省取当前时间。
 */
export function evaluateQuota(input: {
  readonly scope: string;
  readonly limit: number;
  readonly used: number;
  readonly window: string;
  readonly reset_at: Date;
  readonly now?: Date;
}): LimitDecision {
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const reset_at = Math.floor(input.reset_at.getTime() / 1000);
  const after = input.used + 1;
  const allowed = after <= input.limit;
  const remaining = Math.max(0, input.limit - after);
  const retry_after = Math.max(1, reset_at - nowSeconds);

  if (allowed) {
    return { allowed: true, remaining, reset_at, retry_after };
  }

  const error = new PlatformError(ERROR_CODES.QUOTA_EXCEEDED, "配额超限", {
    scope: input.scope,
    limit: input.limit,
    used: input.used,
    window: input.window,
    reset_at,
  });
  return { allowed: false, remaining, reset_at, retry_after, error };
}

/**
 * 请求体体积判定（D6）。
 *
 * 体积超限**不属 429 语义**（`docs/security/rate-quota.md` §2 脚注）：
 * 返回 `10007 PAYLOAD_TOO_LARGE`（413）。
 */
export function evaluatePayloadSize(actual_bytes: number, limit_bytes: number): LimitDecision {
  if (actual_bytes <= limit_bytes) {
    return { allowed: true, remaining: 0, reset_at: 0, retry_after: 0 };
  }
  const error = new PlatformError(ERROR_CODES.PAYLOAD_TOO_LARGE, "请求体过大", {
    limit_bytes,
    actual_bytes,
  });
  return { allowed: false, remaining: 0, reset_at: 0, retry_after: 0, error };
}

/**
 * 智能体自身并发上限判定（`resources.max_concurrency` 或能力级上限）。
 *
 * 达到上限返回 `30006 AGENT_OVERLOADED`（503），**不占用 429 语义**（RQ-05 / RQ-14）。
 */
export function evaluateAgentConcurrency(input: {
  readonly agent_id: string;
  readonly max_concurrency: number;
  readonly inflight: number;
}): LimitDecision {
  const allowed = input.inflight < input.max_concurrency;
  const remaining = Math.max(0, input.max_concurrency - input.inflight - (allowed ? 1 : 0));
  if (allowed) {
    return { allowed: true, remaining, reset_at: 0, retry_after: 0 };
  }
  const error = new PlatformError(ERROR_CODES.AGENT_OVERLOADED, "智能体并发超限", {
    agent_id: input.agent_id,
    max_concurrency: input.max_concurrency,
    inflight: input.inflight,
  });
  return { allowed: false, remaining, reset_at: 0, retry_after: 0, error };
}

/**
 * 平台实际生效的智能体级 QPS（RQ-04）。
 *
 * 智能体自述的 `resources.rate_limit_qps` 只能**收紧**平台阈值，不能放宽。
 * `manifestRateLimitQps <= 0` 表示智能体未声明，用平台阈值。
 */
export function effectiveAgentQps(platformAgentQps: number, manifestRateLimitQps: number): number {
  if (manifestRateLimitQps <= 0) {
    return platformAgentQps;
  }
  return Math.min(platformAgentQps, manifestRateLimitQps);
}

/**
 * 项目级覆盖的裁剪（RQ-08）。
 *
 * 项目级配置**只能收紧不能放宽**平台默认值：取值大于平台默认时按平台默认执行。
 * `projectValue` 为 `undefined` 表示项目未配置该项。
 */
export function clampProjectLimit(
  projectValue: number | undefined,
  platformDefault: number,
): number {
  if (projectValue === undefined) {
    return platformDefault;
  }
  return Math.min(projectValue, platformDefault);
}

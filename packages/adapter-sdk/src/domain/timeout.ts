/**
 * 生效超时的计算（契约 §7.2）。
 *
 * **契约依据**：[适配器契约 §7.2](../../../../docs/contracts/adapter-contract.md)：
 *
 * ```text
 * effective_timeout = min(manifest.runtime.timeout_ms, options.timeout_ms, 部署配置上限)
 * ```
 *
 * | 规则     | 说明                                                                                                 |
 * | -------- | ---------------------------------------------------------------------------------------------------- |
 * | 取 min   | 三者缺省时以 `manifest.runtime.timeout_ms` 为准；`options.timeout_ms` 缺省即不参与比较               |
 * | 上下界   | 下界 100 ms；上界 600000 ms（10 分钟），与 Manifest 一致                                             |
 * | 计时起点 | Adapter 收到请求的时刻；含凭证获取、建连、首字节                                                     |
 * | 超时动作 | 中止上游请求（`AbortSignal`），构造 `30002 AGENT_TIMEOUT`；`details` 记 `timeout_ms` 与 `elapsed_ms` |
 * | 流式超时 | 按**首字节超时**与**空闲超时**分别计时，均取同一 min 值                                              |
 *
 * ## 为什么"部署配置上限"参与取 min
 *
 * 部署级配置是**运维**给这一条部署定的上限；Manifest 是**接入方**写的；
 * 请求里的 `options.timeout_ms` 是**调用方**写的。三者取最小，
 * 任何一个都不能突破另外两个定的界——否则"接入方写 10 分钟"就能吃掉
 * 运维给整条部署留的资源。
 */

/** 超时下界（毫秒）。 */
export const ADAPTER_TIMEOUT_MIN_MS = 100;

/** 超时上界（毫秒，10 分钟）。 */
export const ADAPTER_TIMEOUT_MAX_MS = 600_000;

/** 取 min 所需的三个来源。 */
export interface EffectiveTimeoutInput {
  /** Manifest `runtime.timeout_ms`。 */
  readonly manifest_timeout_ms: number;
  /** 请求里的 `options.timeout_ms`；缺省（`undefined`）即**不参与比较**。 */
  readonly options_timeout_ms?: number | undefined;
  /** 部署配置给出的上限；缺省即**不参与比较**。 */
  readonly deployment_timeout_ms?: number | undefined;
}

/** 只把**有限正数**算作候选。 */
function candidate(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return value;
}

/**
 * 计算生效超时。
 *
 * 返回值一定落在 `[100, 600000]` 内——上下界是**契约硬约束**，
 * 不是建议值。
 */
export function effectiveAdapterTimeoutMs(input: EffectiveTimeoutInput): number {
  const values = [
    candidate(input.manifest_timeout_ms),
    candidate(input.options_timeout_ms),
    candidate(input.deployment_timeout_ms),
  ].filter((value): value is number => value !== undefined);

  // 三个都缺省时以 manifest 为准；manifest 也缺省（非法 Manifest）时落上界。
  const picked = values.length === 0 ? ADAPTER_TIMEOUT_MAX_MS : Math.min(...values);

  return Math.min(ADAPTER_TIMEOUT_MAX_MS, Math.max(ADAPTER_TIMEOUT_MIN_MS, picked));
}

/** 生效超时是否**已经被触顶**（用于排障：`timeout_ms` 顶到上界说明三处都写大了）。 */
export function isTimeoutClamped(value: number): boolean {
  return value >= ADAPTER_TIMEOUT_MAX_MS;
}

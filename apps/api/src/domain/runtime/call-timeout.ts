/**
 * 单次调用超时判定（领域内核）。
 *
 * **契约依据**：
 *   - `docs/contracts/stream-async.md` §5.3（超时与心跳）；
 *   - `docs/contracts/stream-async.md` §7.1（两个"超时"必须区分）；
 *   - `docs/contracts/openapi.yaml` 的 `InvokeRequest.options.timeout_ms`
 *     （`minimum: 100`、`maximum: 600000`）。
 *
 * 本文件是**纯 TypeScript**：不引 NestJS、不引数据库驱动（ES-10）。
 *
 * ## 规则
 *
 * ```text
 * effective = min(manifest.runtime.timeout_ms,
 *                 options.timeout_ms,          // 缺省表示不额外收紧
 *                 deployment.config.timeout_ms, // 缺省表示不额外收紧
 *                 600000)                      // 硬上限
 * ```
 *
 * 三者取**最小**而不是"后者覆盖前者"：调用方声明的 5 秒不能把智能体自述的
 * 60 秒拉长，部署配置同理。**收紧永远生效，放宽永远不生效**。
 *
 * ## 与任务生命周期上限的关系
 *
 * 这里的 `effective` 只约束**一次 HTTP 调用**；异步任务整体存活 24 小时
 * 是另一件事（§7.1："两者互不覆盖"）。两者不要混进同一个常量。
 */

/** 单次调用超时的硬上限：10 分钟。 */
export const CALL_TIMEOUT_MAX_MS = 600_000;

/** 单次调用超时的硬下限：100ms（OpenAPI `minimum`）。 */
export const CALL_TIMEOUT_MIN_MS = 100;

/** 计算单次调用超时所需的输入。 */
export interface CallTimeoutInput {
  /** Manifest `runtime.timeout_ms`。 */
  readonly manifest_timeout_ms: number | undefined;
  /** 请求里的 `options.timeout_ms`。 */
  readonly options_timeout_ms: number | undefined;
  /** 部署级配置 `config.timeout_ms`。 */
  readonly deployment_timeout_ms: number | undefined;
}

/**
 * 计算生效的单次调用超时（毫秒）。
 *
 * 缺省值：`manifest_timeout_ms` 缺省时用硬上限 `600000`——
 * "没有声明超时"不等于"无限等待"。
 */
export function effectiveCallTimeoutMs(input: CallTimeoutInput): number {
  const candidates: number[] = [CALL_TIMEOUT_MAX_MS];

  if (
    input.manifest_timeout_ms !== undefined &&
    Number.isFinite(input.manifest_timeout_ms) &&
    input.manifest_timeout_ms > 0
  ) {
    candidates.push(input.manifest_timeout_ms);
  }
  if (
    input.options_timeout_ms !== undefined &&
    Number.isFinite(input.options_timeout_ms) &&
    input.options_timeout_ms > 0
  ) {
    candidates.push(input.options_timeout_ms);
  }
  if (
    input.deployment_timeout_ms !== undefined &&
    Number.isFinite(input.deployment_timeout_ms) &&
    input.deployment_timeout_ms > 0
  ) {
    candidates.push(input.deployment_timeout_ms);
  }

  const smallest = Math.min(...candidates);
  return Math.max(CALL_TIMEOUT_MIN_MS, Math.min(smallest, CALL_TIMEOUT_MAX_MS));
}

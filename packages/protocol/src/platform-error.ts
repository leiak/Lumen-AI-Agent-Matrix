/**
 * 平台业务异常。
 *
 * 契约依据：
 *   - `docs/contracts/error-codes.md` —— 错误码是**唯一真源**，码值一律取自
 *     `ERROR_CODES`（ES-50 禁止在代码里硬编码码位）。
 *   - ADR-0008 / C-12 —— `code → HTTP` 是**函数**：每个码唯一确定一个 HTTP 状态，
 *     同一状态可以承载多个码。`httpStatusFor` 就是这条函数的唯一实现。
 *   - C-18 —— 失败时包络的 `data` 恒为 `null`，结构化上下文放 `details`。
 *
 * 用法：`throw new PlatformError(ERROR_CODES.MANIFEST_INVALID, "…", { errors: [...] })`。
 * 接口层的异常过滤器负责把它翻译成包络 + HTTP 状态。
 */

import { ERROR_CODES } from "./generated/error-codes";
import { httpStatusFor, type ErrorDetails } from "./envelope";

export class PlatformError extends Error {
  /** 平台错误码（来自真源）。 */
  readonly code: number;

  /** 失败时可携带的结构化上下文（放包络的 `details`）。 */
  readonly details: ErrorDetails | undefined;

  constructor(code: number, message: string, details?: ErrorDetails) {
    super(message);
    this.name = "PlatformError";
    this.code = code;
    this.details = details;
  }

  /**
   * 该错误对应的 HTTP 状态码。
   *
   * 码值不在真源内时**抛错**而不是回落到 500 —— 一个不存在的码说明真源与代码
   * 已经漂移（ES-51），必须让它在测试里立刻炸掉，而不是静默降级。
   */
  get httpStatus(): number {
    const status = httpStatusFor(this.code);
    if (status === undefined) {
      throw new Error(`错误码 ${this.code} 不在真源内，拒绝映射 HTTP 状态（ES-51）。`);
    }
    return status;
  }
}

/** 构造"Manifest 校验失败"异常。 */
export function manifestInvalid(errors: readonly unknown[]): PlatformError {
  return new PlatformError(ERROR_CODES.MANIFEST_INVALID, "Manifest 校验失败", { errors });
}

/** 构造"幂等键冲突"异常。 */
export function idempotencyKeyConflict(idempotencyKey: string): PlatformError {
  return new PlatformError(ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT, "幂等键冲突", {
    idempotency_key: idempotencyKey,
  });
}

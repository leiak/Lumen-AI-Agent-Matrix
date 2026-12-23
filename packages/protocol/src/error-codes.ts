/**
 * 错误码常量与查询函数。
 *
 * 本文件**不含任何手写码值**：所有码值与 HTTP 映射都来自生成物
 * `src/generated/error-codes.ts`（真源 `docs/contracts/error-codes.yaml`）。
 *
 * 业务代码只能用这里导出的常量，**禁止**写裸数字（工程规范 §2.3「错误码」强制点）。
 */

export {
  ERROR_CODES,
  ERROR_CODE_META,
  ERROR_CODE_TABLE_VERSION,
  ERROR_CATEGORIES,
  HTTP_STATUS_BY_CODE,
} from "./generated/error-codes";

export type { ErrorCode, ErrorCodeMeta, ErrorCodeName } from "./generated/error-codes";

import {
  ERROR_CODES,
  ERROR_CODE_META,
  HTTP_STATUS_BY_CODE,
  type ErrorCodeMeta,
} from "./generated/error-codes";

/** 码值是否在真源内登记。 */
export function isKnownErrorCode(code: number): boolean {
  return Object.prototype.hasOwnProperty.call(ERROR_CODE_META, code);
}

/** 取码值元数据；未登记返回 `undefined`。 */
export function getErrorMeta(code: number): ErrorCodeMeta | undefined {
  return ERROR_CODE_META[code];
}

/** 码值 → HTTP 状态码；未登记返回 `undefined`。 */
export function httpStatusOf(code: number): number | undefined {
  return HTTP_STATUS_BY_CODE[code];
}

/**
 * 该错误码是否允许客户端重试。
 *
 * 自动重试的前提是**幂等或带 `Idempotency-Key`**（见 `docs/contracts/error-codes.md`）。
 */
export function isRetryable(code: number): boolean {
  return getErrorMeta(code)?.retryable ?? false;
}

/** 该错误码是否终止流程（编排节点遇到 fatal 错误默认失败并触发补偿）。 */
export function isFatal(code: number): boolean {
  return getErrorMeta(code)?.fatal ?? false;
}

/** 成功码（0）。 */
export const SUCCESS_CODE: number = ERROR_CODES.OK;

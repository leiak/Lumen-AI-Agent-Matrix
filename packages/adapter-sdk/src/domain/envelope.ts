/**
 * 平台包络的构造（契约 §2 / §6.3 规则 4 ~ 6）。
 *
 * **契约依据**：
 *   - [响应包络契约 §2 / §3](../../../../docs/contracts/response-envelope.md)：
 *     字段集**恒为 6 项**（`code` / `message` / `data` / `trace_id` /
 *     `request_id` / `timestamp`），失败时 `data` 恒为 `null`，
 *     `details` **仅在失败时**可出现（C-18）；
 *   - [适配器契约 §6.3](../../../../docs/contracts/adapter-contract.md)：
 *     规则 4「`data` 恒为 null」、规则 5「`message` 用英文短描述」、
 *     规则 6「不得吞码」。
 *
 * ## 为什么 `message` 取码表的 `name_en` 而不是上游原文
 *
 * 上游原文可能是中文、可能是一整段堆栈、可能含敏感内容。把它塞进 `message`
 * 会让客户端**按文案做逻辑判断**（契约明写 `message` 不得用于逻辑判断，
 * 但人一定会这么做）。所以：`message` 取码表英文短描述，
 * 上游原文放 `details.raw_excerpt`。
 */

import { ERROR_CODES, ERROR_CODE_META } from "@agentvisor/protocol";

import type { AdapterEnvelope } from "./adapter-contract";

/** 构造包络所需的上下文。 */
export interface EnvelopeContext {
  readonly trace_id: string;
  readonly request_id: string;
  /** 时间戳（ISO 8601）；缺省取当前时刻。 */
  readonly timestamp?: string;
}

/** 成功包络：`code` 恒为 0，且**不带** `details`。 */
export function adapterSuccessEnvelope(data: unknown, ctx: EnvelopeContext): AdapterEnvelope {
  return {
    code: ERROR_CODES.OK,
    message: "success",
    data,
    trace_id: ctx.trace_id,
    request_id: ctx.request_id,
    timestamp: ctx.timestamp ?? new Date().toISOString(),
  };
}

/**
 * 失败包络：`data` 恒为 `null`，`message` 取码表英文短描述。
 *
 * @param code 平台错误码；**不允许**为 0（成功码）——那会让"成功"与"失败"
 *   无法区分（C-18 的整个意义就在这里）。
 */
export function adapterFailureEnvelope(
  code: number,
  ctx: EnvelopeContext,
  details?: Record<string, unknown>,
): AdapterEnvelope {
  if (code === ERROR_CODES.OK) {
    throw new Error("失败包络的 code 不能是 0（成功码），否则成功与失败无法区分。");
  }
  return {
    code,
    message: ERROR_CODE_META[code]?.nameEn ?? "adapter error",
    data: null,
    trace_id: ctx.trace_id,
    request_id: ctx.request_id,
    timestamp: ctx.timestamp ?? new Date().toISOString(),
    ...(details === undefined ? {} : { details }),
  };
}

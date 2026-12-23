/**
 * 统一响应包络（对应 `docs/contracts/response-envelope.md` 与
 * `docs/contracts/response-envelope.schema.json`）。
 *
 * 字段集**恒定 6 项**：code / message / data / trace_id / request_id / timestamp。
 * `details` 只在失败时可出现；失败时 `data` 恒为 `null`（C-18）。
 *
 * 平台侧失败必有非 2xx，且 `code → HTTP` 是函数（每个码唯一确定一个 HTTP 状态；
 * 同一状态可承载多个码）（ADR-0008、C-12）；
 * 智能体侧允许 `200 + 非 0 code`，由 Adapter 归一化——**方向不能反**。
 */

import { ERROR_CODES, HTTP_STATUS_BY_CODE } from "./generated/error-codes";

/** 链路标识：`tr_<26 位 ULID>`。 */
export type TraceId = string;
/** 请求标识：`req_<26 位 ULID>`。 */
export type RequestId = string;

/** 失败时可携带的结构化上下文。 */
export type ErrorDetails = Record<string, unknown>;

/** 成功包络：`data` 承载业务结果。 */
export interface SuccessEnvelope<T> {
  code: number;
  message: string;
  data: T;
  trace_id: TraceId;
  request_id: RequestId;
  timestamp: string;
}

/** 失败包络：`data` 恒为 `null`，可带 `details`。 */
export interface FailureEnvelope {
  code: number;
  message: string;
  data: null;
  trace_id: TraceId;
  request_id: RequestId;
  timestamp: string;
  details?: ErrorDetails;
}

export type Envelope<T> = SuccessEnvelope<T> | FailureEnvelope;

/** 分页元数据（offset 分页，page 从 1 起，C-17）。 */
export interface PageMeta<T> {
  items: readonly T[];
  page: number;
  page_size: number;
  total: number;
  has_next: boolean;
}

/** 构造包络所需的上下文。 */
export interface EnvelopeContext {
  trace_id: TraceId;
  request_id: RequestId;
  timestamp?: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * 构造成功包络。
 *
 * 成功时 `code` 恒为 `ERROR_CODES.OK`（0），且**不带** `details`。
 */
export function successEnvelope<T>(data: T, ctx: EnvelopeContext): SuccessEnvelope<T> {
  return {
    code: ERROR_CODES.OK,
    message: "success",
    data,
    trace_id: ctx.trace_id,
    request_id: ctx.request_id,
    timestamp: ctx.timestamp ?? nowIso(),
  };
}

/**
 * 构造失败包络。
 *
 * 三条硬约束（`response-envelope.md` §3）：
 *   ① `code` 非 0 且取值来自错误码真源；
 *   ② `data` 恒为 `null`；
 *   ③ 6 个字段一个不少。
 */
export function failureEnvelope(
  code: number,
  message: string,
  ctx: EnvelopeContext,
  details?: ErrorDetails,
): FailureEnvelope {
  if (code === ERROR_CODES.OK) {
    throw new Error("失败包络的 code 不能是 0（成功码），否则成功与失败无法区分。");
  }
  const envelope: FailureEnvelope = {
    code,
    message,
    data: null,
    trace_id: ctx.trace_id,
    request_id: ctx.request_id,
    timestamp: ctx.timestamp ?? nowIso(),
  };
  if (details !== undefined) {
    envelope.details = details;
  }
  return envelope;
}

/** 码值 → HTTP 状态码。码值不在真源内时返回 `undefined`。 */
export function httpStatusFor(code: number): number | undefined {
  return HTTP_STATUS_BY_CODE[code];
}

/** 判定一个包络是否成功（唯一判定依据是 `code`，不是 HTTP 状态码）。 */
export function isSuccess<T>(envelope: Envelope<T>): envelope is SuccessEnvelope<T> {
  return envelope.code === ERROR_CODES.OK;
}

/**
 * 响应包络的解包与错误分类。
 *
 * 真源：`docs/contracts/response-envelope.md`（规则 C-18）与
 * `docs/platform/console-views.md` §2.2（全局错误处理）。
 *
 * ## 失败判定是**双重**的
 *
 * 平台侧失败必有非 2xx（C-12），但控制台**不依赖**这条不变式：
 * 只要 `HTTP 非 2xx` **或** `code !== 0`，就判失败。两个条件任一成立即失败，
 * 避免"HTTP 200 + 非 0 code"被当成成功而渲染出空页面。
 *
 * ## 错误必须带 trace_id
 *
 * 规则 CV-04 要求每一级错误态都展示 `trace_id`。服务端错误直接取包络里的
 * `trace_id`；客户端自己产生的错误（网络中断、响应体不是包络）没有服务端
 * trace，这里生成本地 trace（`tr_local_` 前缀，与服务端 `tr_<ULID26>` 区分），
 * 保证用户报障时手上永远有一个可引用的串。
 */
import { ERROR_CODES } from "@agentvisor/protocol";

/** 统一响应包络。字段集恒定 6 项，`details` 只在失败且有内容时出现。 */
export interface Envelope<T> {
  readonly code: number;
  readonly message: string;
  readonly data: T | null;
  readonly trace_id: string;
  readonly request_id: string;
  readonly timestamp: string;
  readonly details?: Record<string, unknown>;
}

/** 错误来源分类。 */
export type ApiErrorKind =
  /** 服务端返回的失败包络。 */
  | "api"
  /** 网络中断 / 连接失败（没有响应）。 */
  | "network"
  /** 响应体不是合法包络（网关错误页、被截断的响应）。 */
  | "serialization";

/** 控制台统一的错误类型。 */
export class ApiError extends Error {
  public readonly code: number;
  public readonly httpStatus: number;
  public readonly traceId: string;
  public readonly requestId: string;
  public readonly details: Record<string, unknown> | undefined;
  public readonly kind: ApiErrorKind;

  public constructor(init: {
    code: number;
    message: string;
    httpStatus?: number;
    traceId?: string;
    requestId?: string;
    details?: Record<string, unknown> | undefined;
    kind?: ApiErrorKind;
  }) {
    super(init.message);
    this.name = "ApiError";
    this.code = init.code;
    this.httpStatus = init.httpStatus ?? 0;
    this.traceId = init.traceId ?? "";
    this.requestId = init.requestId ?? "";
    this.details = init.details;
    this.kind = init.kind ?? "api";
    // 让 `instanceof` 在编译目标降级后依然可靠。
    Object.setPrototypeOf(this, ApiError.prototype);
  }

  /** 是否值得让用户点"重试"。 */
  public get retryable(): boolean {
    return this.kind === "network" || this.kind === "serialization" || this.httpStatus >= 500;
  }
}

/**
 * 生成本地 trace id。
 *
 * 服务端 trace 形如 `tr_<ULID26>`；本地生成的前缀是 `tr_local_`，让人一眼能看出
 * 这个串来自浏览器而不是服务端——服务端日志里查不到它。
 */
export function localTraceId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `tr_local_${random}${Date.now().toString(36)}`;
}

/** 判断一个值是否是合法包络。 */
export function isEnvelope(value: unknown): value is Envelope<unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<Envelope<unknown>>;
  return (
    typeof candidate.code === "number" &&
    typeof candidate.message === "string" &&
    typeof candidate.trace_id === "string" &&
    typeof candidate.request_id === "string" &&
    typeof candidate.timestamp === "string" &&
    "data" in candidate
  );
}

/**
 * 解包成功包络；失败则抛出 {@link ApiError}。
 *
 * `code !== 0` 判失败；`code === 0` 但 `data === null` 也判失败——
 * 成功响应必须带载荷，空载荷说明服务端违约。
 *
 * ## 为什么入参是 `Envelope<unknown>`
 *
 * 运行时校验只能确认"它长得像包络"，**确认不了 `data` 的具体形状**
 * （那是各端点 schema 的事，前端不重复校验一遍）。
 * 所以类型断言集中在这**一处**：调用方声明 `T`（它知道该端点的载荷形状），
 * 由本函数把 `data` 断言成 `T`。别处不再出现裸断言。
 */
export function unwrapEnvelope<T>(envelope: Envelope<unknown>): T {
  if (envelope.code !== 0) {
    throw new ApiError({
      code: envelope.code,
      message: envelope.message,
      traceId: envelope.trace_id,
      requestId: envelope.request_id,
      details: envelope.details,
      kind: "api",
    });
  }
  if (envelope.data === null || envelope.data === undefined) {
    throw new ApiError({
      code: ERROR_CODES.SERIALIZATION_ERROR,
      message: "响应缺少 data 字段",
      traceId: envelope.trace_id,
      requestId: envelope.request_id,
      kind: "serialization",
    });
  }
  return envelope.data as T;
}

/**
 * 把一次 HTTP 交互的结果转成 {@link ApiError}。
 *
 * @param httpStatus HTTP 状态码（网络中断时传 0）。
 * @param body 响应体（已解析；不是合法包络时传原始值）。
 */
export function toApiError(httpStatus: number, body: unknown): ApiError {
  if (isEnvelope(body)) {
    const code = body.code !== 0 ? body.code : ERROR_CODES.INTERNAL_ERROR;
    return new ApiError({
      code,
      message: body.message,
      httpStatus,
      traceId: body.trace_id,
      requestId: body.request_id,
      details: body.details,
      kind: "api",
    });
  }
  return new ApiError({
    code: ERROR_CODES.SERIALIZATION_ERROR,
    message: "响应不是合法的平台包络",
    httpStatus,
    traceId: localTraceId(),
    kind: "serialization",
  });
}

/** 网络中断（没有拿到任何响应）。 */
export function toNetworkError(cause?: unknown): ApiError {
  const detail = cause instanceof Error ? cause.message : "";
  return new ApiError({
    code: ERROR_CODES.DEPENDENCY_UNAVAILABLE,
    message: detail === "" ? "无法连接平台服务" : `无法连接平台服务：${detail}`,
    httpStatus: 0,
    traceId: localTraceId(),
    kind: "network",
  });
}

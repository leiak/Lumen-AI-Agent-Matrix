/**
 * 统一异常过滤器 —— **宿主侧失败的唯一出口**。
 *
 * 契约依据：
 *   - `docs/contracts/adapter-runtime.md` §4.1（失败必有非 2xx + 6 项包络）、§6（错误口径）；
 *   - `docs/contracts/response-envelope.md` §2 / §3（包络恒定 6 字段）；
 *   - `docs/conflict-ledger.md` C-12（平台侧失败必有非 2xx）、C-18（失败时 `data` 恒为 `null`）。
 *
 * ## 它保证的三件事
 *
 *   ① **包络字段集恒定 6 项**（C-18）：失败时 `data` 恒为 `null`，
 *      `details` 只在有内容时出现。哪怕是"框架抛的异常"也必须走这里，
 *      否则会出现 NestJS 默认的 `{statusCode, message, error}` 那种**非契约形态**。
 *   ② **`code → HTTP` 是函数**（C-12 / ADR-0008）：HTTP 状态**由错误码推导**，
 *      不是由异常类型推导。嵌套 HTTP 异常先映射成错误码，再由错误码反查状态。
 *   ③ **凭证明文不进 `details`**（ES-61 / TC-ADAPTER-RPC-9）：宿主拿得到
 *      凭证明文（ADR-0019 §三），所以这里必须**再挡一次**——
 *      "上游实现不小心把凭证塞进错误详情"是可能的，而包络是**回给调用方**的。
 */

import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from "@nestjs/common";
import {
  ERROR_CODES,
  PlatformError,
  failureEnvelope,
  httpStatusFor,
  newId,
} from "@agentvisor/protocol";

/** 最小请求结构。 */
interface HttpRequestLike {
  readonly headers: Record<string, string | string[] | undefined>;
}

/** 最小响应结构。 */
interface HttpResponseLike {
  status(code: number): HttpResponseLike;
  json(body: unknown): void;
}

/** 记录日志用的最小结构（接口层不直接依赖 logger 包）。 */
interface LoggerLike {
  error(details: Record<string, unknown>, message: string): void;
}

/**
 * 命中即整体删除的键名（小写精确匹配 + 少量明确的子串）。
 *
 * 与 `apps/api` 的同名清单保持一致——两边是**同一份**规则，
 * 抄成两套就会出现"api 挡住了、宿主没挡住"。
 */
const SECRET_DETAIL_KEYS: readonly string[] = [
  "plaintext",
  "secret",
  "password",
  "passwd",
  "token",
  "ciphertext",
  "key_hash",
  "key_lookup",
  "authorization",
  "api_key",
  "private_key",
  "access_key",
  "secret_key",
  "credential",
];

@Catch()
export class PlatformExceptionFilter implements ExceptionFilter {
  constructor(private readonly logger?: LoggerLike) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<HttpResponseLike>();
    const request = http.getRequest<HttpRequestLike>();

    const { code, message, details } = this.classify(exception);
    const status = httpStatusFor(code) ?? 500;
    const context = envelopeContext(request.headers);

    response.status(status).json(failureEnvelope(code, message, context, details));
  }

  /** 把任意异常归类成「错误码 + 人话 + 可暴露的 details」。 */
  private classify(exception: unknown): {
    code: number;
    message: string;
    details: Record<string, unknown> | undefined;
  } {
    if (exception instanceof PlatformError) {
      const details =
        exception.details === undefined ? undefined : sanitizeErrorDetails(exception.details);
      return { code: exception.code, message: exception.message, details };
    }

    if (isJsonParseError(exception)) {
      // 请求体不是合法 JSON → `10002`（契约 §6）。
      // 它**不是** `10001`：`10001` 说"字段不合法"，`10002` 说"根本不是 JSON"，
      // 两者的排障方向完全不同（前者查平台侧拼装，后者查传输层截断）。
      return { code: ERROR_CODES.INVALID_JSON, message: "请求体不是合法 JSON", details: undefined };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code = codeForHttpException(status);
      return { code, message: defaultMessage(code), details: undefined };
    }

    // 未知异常：只落 500，原始信息进日志不进响应体。
    this.logger?.error(
      {
        error: exception instanceof Error ? exception.message : String(exception),
        stack: exception instanceof Error ? exception.stack : undefined,
      },
      "未分类异常，已归一为 50001 INTERNAL_ERROR",
    );
    return { code: ERROR_CODES.INTERNAL_ERROR, message: "平台内部错误", details: undefined };
  }
}

/**
 * 判断异常是不是"请求体不是合法 JSON"。
 *
 * body-parser 抛的是带 `type: "entity.parse.failed"` 与 `status: 400` 的
 * `SyntaxError`——它**不是** `HttpException`，所以框架的默认处理会把它
 * 归成 500。而它明明是客户端的问题。
 */
function isJsonParseError(exception: unknown): boolean {
  if (typeof exception !== "object" || exception === null) {
    return false;
  }
  const candidate = exception as { type?: unknown; status?: unknown; statusCode?: unknown };
  if (candidate.type === "entity.parse.failed") {
    return true;
  }
  const status = candidate.status ?? candidate.statusCode;
  return status === 400 && exception instanceof SyntaxError;
}

/**
 * 框架异常 → 平台错误码。
 *
 * NestJS 抛出的 `HttpException` 主要是请求体解析失败（400）、
 * 路由未匹配（404）、方法不允许（405）等。
 */
function codeForHttpException(status: number): number {
  switch (status) {
    case 400:
      return ERROR_CODES.INVALID_PARAM;
    case 401:
      return ERROR_CODES.UNAUTHENTICATED;
    case 404:
      return ERROR_CODES.NOT_FOUND;
    case 405:
      return ERROR_CODES.NOT_FOUND;
    case 413:
      return ERROR_CODES.PAYLOAD_TOO_LARGE;
    case 415:
      return ERROR_CODES.UNSUPPORTED_CONTENT_TYPE;
    default:
      return ERROR_CODES.INTERNAL_ERROR;
  }
}

/**
 * 构造包络的链路上下文。
 *
 * 优先取**平台侧随请求带过来的** `X-Platform-Trace-Id` / `X-Platform-Request-Id`：
 * 401（令牌不对）与 400（请求体非法）这两种失败**还没走到解析请求体**，
 * 只能从请求头拿到平台的标识——否则宿主会另生成一套 id，
 * 排障时同一个故障在两侧对不上号。
 */
function envelopeContext(headers: Record<string, string | string[] | undefined>): {
  trace_id: string;
  request_id: string;
} {
  return {
    trace_id: headerValue(headers, "x-platform-trace-id") ?? newId("trace"),
    request_id: headerValue(headers, "x-platform-request-id") ?? newId("request"),
  };
}

/** 取请求头（大小写不敏感；数组取第一项）。 */
function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (typeof direct === "string") {
    return direct;
  }
  if (Array.isArray(direct)) {
    return direct[0];
  }
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) {
      continue;
    }
    if (typeof value === "string") {
      return value;
    }
    if (Array.isArray(value)) {
      return value[0];
    }
  }
  return undefined;
}

/** 剔除错误 `details` 里的敏感字段（命中即**整体删除**，不是打码）。 */
export function sanitizeErrorDetails(details: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (isSecretDetailKey(key)) {
      continue;
    }
    out[key] = sanitizeValue(value);
  }
  return out;
}

/** 键名是否命中敏感清单。 */
function isSecretDetailKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SECRET_DETAIL_KEYS.some((candidate) => lower === candidate || lower.includes(candidate));
}

/** 递归脱敏（嵌套对象与数组一并处理）。 */
function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    return sanitizeErrorDetails(value as Record<string, unknown>);
  }
  return value;
}

/** 没有消息时的兜底文案（按错误码）。 */
function defaultMessage(code: number): string {
  switch (code) {
    case ERROR_CODES.INVALID_PARAM:
      return "请求参数不合法";
    case ERROR_CODES.UNAUTHENTICATED:
      return "未认证";
    case ERROR_CODES.NOT_FOUND:
      return "资源不存在";
    case ERROR_CODES.PAYLOAD_TOO_LARGE:
      return "请求体过大";
    case ERROR_CODES.UNSUPPORTED_CONTENT_TYPE:
      return "不支持的内容类型";
    default:
      return "平台内部错误";
  }
}

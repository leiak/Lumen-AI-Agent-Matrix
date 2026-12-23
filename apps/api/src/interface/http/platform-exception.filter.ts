/**
 * 统一异常过滤器 —— **平台侧失败的唯一出口**。
 *
 * ## 它保证的三件事
 *
 *   ① **包络字段集恒定 6 项**（C-18）：失败时 `data` 恒为 `null`，
 *      `details` 只在有内容时出现。哪怕是"框架抛的异常"也必须走这里，
 *      否则会出现 NestJS 默认的 `{statusCode, message, error}` 那种**非契约形态**。
 *   ② **`code → HTTP` 是函数**（C-12 / ADR-0008）：HTTP 状态**由错误码推导**，
 *      不是由异常类型推导。嵌套 HTTP 异常（如框架的 404）先映射成错误码，
 *      再由错误码反查状态——方向反了就会出现"同一个码在不同路由上状态不同"。
 *   ③ **平台侧失败必有非 2xx**（AI-18）：不存在"HTTP 200 + 非 0 code"的平台响应。
 *      （智能体→平台方向允许那种形态，由 Adapter 归一化，见 C-53。）
 *
 * ## 未知异常怎么办
 *
 * 一律落 `50001 INTERNAL_ERROR`（HTTP 500），并且**不把原始异常信息放进 `details`**——
 * 内部堆栈可能带连接串、路径、甚至密钥片段。原始错误交给日志系统，
 * 客户端只拿到一个码和一句人话。
 */

import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from "@nestjs/common";
import { ERROR_CODES, PlatformError, failureEnvelope, httpStatusFor } from "@agentvisor/protocol";

import { sanitizeErrorDetails } from "./error-details";
import { buildRequestMeta, type RequestMeta } from "./request-meta";

/** 最小请求结构。 */
interface HttpRequestLike {
  readonly headers: Record<string, string | string[] | undefined>;
  requestMeta?: RequestMeta;
}

/** 最小响应结构。 */
interface HttpResponseLike {
  status(code: number): HttpResponseLike;
  json(body: unknown): void;
}

/** 记录日志用的最小结构（本过滤器不直接依赖 logger 包，避免接口层→基础设施的耦合）。 */
interface LoggerLike {
  error(details: Record<string, unknown>, message: string): void;
}

/**
 * 框架异常 → 平台错误码。
 *
 * **只覆盖我们真的会遇到的几种**：NestJS 抛出的 `HttpException` 主要是
 * 路由未匹配（404）、请求体解析失败（400）、方法不允许（405）等。
 * 语义更精确的资源不存在请用 `10004 NOT_FOUND` 或专属码（如 `20013`）。
 */
function codeForHttpException(status: number): number {
  switch (status) {
    case 400:
      return ERROR_CODES.INVALID_PARAM;
    case 401:
      return ERROR_CODES.UNAUTHENTICATED;
    case 403:
      return ERROR_CODES.ROLE_FORBIDDEN;
    case 404:
      return ERROR_CODES.NOT_FOUND;
    case 405:
      return ERROR_CODES.NOT_FOUND;
    case 409:
      return ERROR_CODES.CONFLICT;
    case 413:
      return ERROR_CODES.PAYLOAD_TOO_LARGE;
    case 415:
      return ERROR_CODES.UNSUPPORTED_CONTENT_TYPE;
    case 429:
      return ERROR_CODES.RATE_LIMITED;
    default:
      return ERROR_CODES.INTERNAL_ERROR;
  }
}

@Catch()
export class PlatformExceptionFilter implements ExceptionFilter {
  constructor(private readonly logger?: LoggerLike) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<HttpResponseLike>();
    const request = http.getRequest<HttpRequestLike>();
    const meta = request.requestMeta ?? buildRequestMeta(request.headers);

    const { code, message, details } = this.classify(exception);
    const status = httpStatusFor(code) ?? 500;

    response
      .status(status)
      .json(
        failureEnvelope(
          code,
          message,
          { trace_id: meta.trace_id, request_id: meta.request_id },
          details,
        ),
      );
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

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code = codeForHttpException(status);
      const payload = exception.getResponse();
      const message = extractMessage(payload) ?? defaultMessage(code);
      return { code, message, details: undefined };
    }

    // 未知异常：只落 500，原始信息进日志不进响应体。
    this.logger?.error(
      {
        error: exception instanceof Error ? exception.message : String(exception),
        stack: exception instanceof Error ? exception.stack : undefined,
      },
      "未分类异常，已归一为 50001 INTERNAL_ERROR",
    );
    return {
      code: ERROR_CODES.INTERNAL_ERROR,
      message: "平台内部错误",
      details: undefined,
    };
  }
}

/** 从 NestJS 的异常响应体里取 `message`。 */
function extractMessage(payload: unknown): string | undefined {
  if (typeof payload === "string") {
    return payload;
  }
  if (payload !== null && typeof payload === "object") {
    const message = (payload as { message?: unknown }).message;
    if (typeof message === "string") {
      return message;
    }
    if (Array.isArray(message)) {
      const parts = message.filter((item): item is string => typeof item === "string");
      return parts.length > 0 ? parts.join("；") : undefined;
    }
  }
  return undefined;
}

/** 没有消息时的兜底文案（按错误码）。 */
function defaultMessage(code: number): string {
  switch (code) {
    case ERROR_CODES.INVALID_PARAM:
      return "请求参数不合法";
    case ERROR_CODES.UNAUTHENTICATED:
      return "未认证";
    case ERROR_CODES.ROLE_FORBIDDEN:
      return "角色权限不足";
    case ERROR_CODES.NOT_FOUND:
      return "资源不存在";
    case ERROR_CODES.CONFLICT:
      return "资源冲突";
    case ERROR_CODES.PAYLOAD_TOO_LARGE:
      return "请求体过大";
    case ERROR_CODES.UNSUPPORTED_CONTENT_TYPE:
      return "不支持的内容类型";
    case ERROR_CODES.RATE_LIMITED:
      return "请求过于频繁";
    default:
      return "平台内部错误";
  }
}

/**
 * 平台 API 客户端。
 *
 * 真源：`docs/contracts/openapi.yaml`（端点形状）、
 * `docs/contracts/response-envelope.md`（包络）、
 * `docs/security/auth-security.md` §4（认证）。
 *
 * ## 为什么自己写而不是装 axios
 *
 * 平台侧只有一种认证方式：**`Authorization: Bearer <JWT>` 请求头**
 * （`apps/api/src/interface/http/request-headers.ts` 只读这一个头，
 * 且与 `X-Agent-Key` 互斥）。客户端因此只需要：
 *   ① 加一个头；② 发一次请求；③ 按包络判定成败。
 * 这三件事用 `fetch` 十几行就够，引入 axios 只会多一个依赖与一层抽象。
 *
 * ## 失败判定
 *
 * 双重判定（HTTP 非 2xx **或** `code !== 0`），见 `envelope.ts` 的说明。
 */
import { ERROR_CODES } from "@agentvisor/protocol";

import {
  type Envelope,
  ApiError,
  isEnvelope,
  localTraceId,
  toApiError,
  toNetworkError,
  unwrapEnvelope,
} from "./envelope";
import { createSseParser } from "./sse";

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface RequestOptions {
  method?: HttpMethod;
  /** 查询参数；`undefined` 的键会被丢弃（不拼进 query string）。 */
  query?: Readonly<Record<string, string | number | boolean | undefined>>;
  /** 请求体；存在时序列化为 JSON。 */
  body?: unknown;
  /**
   * 额外请求头。
   *
   * 目前只有一个用途：**`Idempotency-Key`**（C-70）。该键是**请求头**参数，
   * **不能**塞进请求体——`RegisterRequest` 是 `additionalProperties: false` 的
   * `{manifest, dry_run?}`，多送一个键就会被 schema 直接拒绝。
   */
  headers?: Readonly<Record<string, string>>;
  signal?: AbortSignal;
}

export interface ApiClientConfig {
  /** 相对路径（`/v1/...`）默认打到同源；生产由 nginx 反代。 */
  baseUrl?: string;
  /** 取当前 access token；返回 `null` 表示未登录。 */
  getAccessToken: () => string | null;
  /** 便于测试注入。 */
  fetchImpl?: typeof fetch;
  /**
   * 服务端判定"未认证"时回调（`40002` / `40006`）。
   *
   * 认证失效是**全局**事件——不只是当前这次请求失败，而是整个会话死了。
   * 集中在这里回调一次，会话层统一清令牌并跳登录（带 `return_to`），
   * 免得每个查询各自处理一遍。
   */
  onUnauthorized?: () => void;
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly getAccessToken: () => string | null;
  private readonly fetchImpl: typeof fetch;
  private readonly onUnauthorized: (() => void) | undefined;

  public constructor(config: ApiClientConfig) {
    this.baseUrl = config.baseUrl ?? "";
    this.getAccessToken = config.getAccessToken;
    this.fetchImpl = config.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.onUnauthorized = config.onUnauthorized;
  }

  /**
   * 发一次请求并解包 `data`。
   *
   * @throws {ApiError} 网络中断、响应体不是包络、或包络表示失败。
   */
  public async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const url = this.buildUrl(path, options.query);
    const method = options.method ?? "GET";

    const headers: Record<string, string> = { Accept: "application/json" };
    const token = this.getAccessToken();
    if (token !== null && token !== "") {
      headers["Authorization"] = `Bearer ${token}`;
    }
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    // 额外请求头（如 `Idempotency-Key`）放在最后：调用方可以覆盖默认头，
    // 但**不能**把 `Authorization` 覆盖掉——认证头由客户端统一管理。
    for (const [name, value] of Object.entries(options.headers ?? {})) {
      if (name.toLowerCase() === "authorization") {
        continue;
      }
      headers[name] = value;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
      });
    } catch (cause) {
      // 主动取消（AbortError）不该被包装成"网络中断"——调用方靠它区分。
      if (cause instanceof DOMException && cause.name === "AbortError") {
        throw cause;
      }
      throw toNetworkError(cause);
    }

    const body = await this.readBody(response);

    // 认证失效是全局事件：不管 HTTP 状态如何，只要包络说"未认证"就通知会话层。
    if (isEnvelope(body)) {
      const code = body.code;
      if (code === ERROR_CODES.UNAUTHENTICATED || code === ERROR_CODES.TOKEN_EXPIRED) {
        this.onUnauthorized?.();
      }
    }

    if (!response.ok) {
      throw toApiError(response.status, body);
    }
    if (!isEnvelope(body)) {
      throw toApiError(response.status, body);
    }
    // `isEnvelope` 已经是类型守卫，这里不需要再断言一次。
    const envelope: Envelope<unknown> = body;
    if (envelope.code !== 0) {
      throw toApiError(response.status, envelope);
    }
    return unwrapEnvelope<T>(envelope);
  }

  /**
   * 打开一条 SSE 流并逐帧回调。
   *
   * 与 {@link request} 的区别：
   * - 响应**不是**包络，因此不走解包逻辑；
   * - 令牌仍然走 `Authorization` 头（原生 `EventSource` 带不了自定义头）；
   * - 通道不可用时**抛错**，由调用方决定降级策略（CV-23）。
   *
   * @throws {ApiError} 响应不是 SSE 流、HTTP 失败、或网络中断。
   */
  public async streamEvents(
    path: string,
    options: {
      query?: RequestOptions["query"];
      signal?: AbortSignal;
      /**
       * 断线续传游标（`Last-Event-ID` 请求头）。
       *
       * 值是上一条事件的 `event_id`。服务端在**项目范围**内解析它并从该位置
       * **之后**续传；游标不存在 / 已过保留期 → `400`，**不**静默从头开始
       * （那会把保留期内的历史一次性灌给客户端）。
       */
      lastEventId?: string;
      /** 每收到一帧调用一次；`data` 是 `data:` 各行拼接后的负载。 */
      onMessage: (data: string, event: string) => void;
      /**
       * 通道**已建立**时调用一次。
       *
       * SSE 的响应头一发出来连接就算通了——但第一帧可能迟迟不来。
       * 页面要显示"已连接"就必须有一个"连接已建立"的信号，
       * 否则只能靠第一帧到达来推断，用户会以为还连着。
       */
      onOpen?: () => void;
    },
  ): Promise<void> {
    const url = this.buildUrl(path, options.query);
    const headers: Record<string, string> = { Accept: "text/event-stream" };
    const token = this.getAccessToken();
    if (token !== null && token !== "") {
      headers["Authorization"] = `Bearer ${token}`;
    }
    if (options.lastEventId !== undefined && options.lastEventId !== "") {
      headers["Last-Event-ID"] = options.lastEventId;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "GET",
        headers,
        signal: options.signal,
      });
    } catch (cause) {
      // 主动取消（AbortError）不该被包装成"网络中断"——调用方靠它区分。
      if (cause instanceof DOMException && cause.name === "AbortError") {
        throw cause;
      }
      throw toNetworkError(cause);
    }

    if (!response.ok) {
      throw toApiError(response.status, await this.readBody(response));
    }

    const contentType = (response.headers.get("Content-Type") ?? "").toLowerCase();
    if (!contentType.includes("text/event-stream")) {
      throw new ApiError({
        code: ERROR_CODES.SERIALIZATION_ERROR,
        message: "响应不是 SSE 流",
        httpStatus: response.status,
        traceId: localTraceId(),
        kind: "serialization",
      });
    }

    const body = response.body;
    if (body === null) {
      throw new ApiError({
        code: ERROR_CODES.SERIALIZATION_ERROR,
        message: "SSE 响应没有流式内容",
        httpStatus: response.status,
        traceId: localTraceId(),
        kind: "serialization",
      });
    }

    // 响应头已到、且确认是 SSE 流——连接此时才算真正建立。
    options.onOpen?.();

    const reader = body.getReader();
    const decoder = new TextDecoder();
    const parser = createSseParser();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
          options.onMessage(frame.data, frame.event);
        }
      }
      for (const frame of parser.push(decoder.decode())) {
        options.onMessage(frame.data, frame.event);
      }
    } finally {
      reader.releaseLock();
    }
  }

  private buildUrl(path: string, query: RequestOptions["query"]): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined) {
        continue;
      }
      search.append(key, String(value));
    }
    const queryString = search.toString();
    const base = `${this.baseUrl}${path}`;
    return queryString === "" ? base : `${base}?${queryString}`;
  }

  /**
   * 读响应体。
   *
   * 空响应体（204）返回 `null`；非法 JSON 返回原始文本——
   * 让上层的 `toApiError` 把它归类成"不是合法包络"，而不是抛一个 JSON 解析错误
   * （后者会让用户看到"Unexpected token <"这种没有信息量的提示）。
   */
  private async readBody(response: Response): Promise<unknown> {
    const text = await response.text();
    if (text.trim() === "") {
      return null;
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
}

/** 便捷工厂：把 `ApiError` 的 `kind` 暴露给调用方做差异化处理。 */
export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

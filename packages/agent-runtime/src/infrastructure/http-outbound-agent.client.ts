/**
 * 平台 → 智能体的 HTTP 出向客户端（`native` 契约模式）。
 *
 * 契约依据：
 *   - `docs/security/auth-security.md` §6.3（平台 → 智能体的请求头与签名）、
 *     §6.4（出向密钥格式）；
 *   - `docs/contracts/stream-async.md` §2 / §3（SSE 事件序列与字段）、
 *     §5.1（客户端断开 → 取消上游）；
 *   - `docs/contracts/adapter-contract.md` §取消传导（取消 = 中止在途请求）。
 *
 * 本文件属于 `infrastructure` 层：允许碰外部系统（ES-12），但**不含** SQL。
 *
 * ## 取消的机制是「中止在途请求」
 *
 * `native` 模式下智能体没有义务暴露取消端点——契约里取消的定义是
 * "平台 → `ctx.signal`（`AbortSignal`）→ 上游请求"。所以本实现用
 * `AbortController` 记住每个带 `cancel_key` 的在途请求，取消时直接中止它。
 * `adapted` 模式走 Adapter 的 `cancelTask`（另一条端口），不在本文件范围内。
 *
 * ## 签名规范串（C-111）
 *
 * ```text
 * 规范串 = METHOD + "\n" + 目标(pathname+search) + "\n" + 时间戳(秒) + "\n" + sha256hex(body)
 * 签名   = HMAC-SHA256(密钥, 规范串) 的十六进制小写
 * ```
 *
 * 密钥是**出向凭证明文**，只在这一次计算的栈上存在：不进日志、不进错误信息
 * （ES-61 / A-14）。
 *
 * ## 它的家
 *
 * 本文件住在 `@agentvisor/agent-runtime`——出向 HTTP 调用同时服务 api 直调与
 * 编排 agent 节点（ES-04 / ES-14）。签名规范串（C-111）**只有一份实现**：
 * 改一处不改另一处，平台直调能通而编排调不通，且**不会编译报错**。
 */

import { createHash, createHmac } from "node:crypto";

import type {
  OutboundAgentClient,
  OutboundInvokeRequest,
  OutboundInvokeResponse,
  OutboundStreamEvent,
} from "../application/outbound-agent.client";

/** 字节流的最小结构（只依赖 `getReader`，不绑定具体实现）。 */
export interface ByteStreamReaderLike {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  releaseLock(): void;
}

/** 字节流的最小结构。 */
export interface ByteStreamLike {
  getReader(): ByteStreamReaderLike;
}

/** 响应体的最小结构。 */
export interface FetchResponseLike {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
  readonly body: ByteStreamLike | null;
}

/** 请求参数的最小结构。 */
export interface FetchInitLike {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly signal?: AbortSignal;
}

/** 可注入的 fetch（测试用假实现替换它）。 */
export type FetchLike = (url: string, init: FetchInitLike) => Promise<FetchResponseLike>;

/** 客户端可调参数。 */
export interface HttpOutboundAgentClientOptions {
  /** 注入的 fetch；缺省用 Node 内置的全局 `fetch`。 */
  readonly fetchImpl?: FetchLike;
  /** 时钟（测试可注入；签名时间戳取自它）。 */
  readonly now?: () => Date;
}

/** 平台签名头的时间戳格式：Unix 秒。 */
function unixSeconds(date: Date): string {
  return String(Math.floor(date.getTime() / 1000));
}

/** 请求目标（`pathname + search`）。 */
function requestTarget(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

/** 请求体的 SHA-256 十六进制摘要。 */
function sha256Hex(body: string): string {
  return createHash("sha256").update(body).digest("hex");
}

/**
 * 计算出向签名（C-111）。
 *
 * 规范串固定为 `METHOD\n目标\n时间戳\nbody 摘要`——四段、换行分隔，
 * 任何一段都不会出现换行（路径与摘要都是单行），所以不存在"分段歧义"。
 */
export function buildOutboundSignature(input: {
  readonly secret: string;
  readonly method: string;
  readonly url: string;
  readonly timestamp: string;
  readonly body: string;
}): string {
  const canonical = [
    input.method,
    requestTarget(input.url),
    input.timestamp,
    sha256Hex(input.body),
  ].join("\n");
  return createHmac("sha256", input.secret).update(canonical).digest("hex");
}

/** 收集响应头（转小写，便于断言）。 */
function collectHeaders(response: FetchResponseLike): Record<string, string> {
  const headers: Record<string, string> = {};
  const raw = response.headers;
  if (raw === undefined || raw === null) {
    return headers;
  }
  // `Headers` 有 `forEach`，但这里的类型是最小结构——退化为"按需取"是不行的，
  // 因为我们不知道上游会返回哪些头。因此统一走 `entries()`（若存在）。
  const iterable = raw as unknown as {
    entries?: () => Iterable<[string, string]>;
    forEach?: (cb: (value: string, key: string) => void) => void;
  };
  if (typeof iterable.entries === "function") {
    for (const [name, value] of iterable.entries()) {
      headers[name.toLowerCase()] = value;
    }
    return headers;
  }
  if (typeof iterable.forEach === "function") {
    iterable.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
  }
  return headers;
}

export class HttpOutboundAgentClient implements OutboundAgentClient {
  /** 在途请求（键为 `cancel_key`）→ 中止器。 */
  private readonly inflight = new Map<string, AbortController>();

  private readonly fetchImpl: FetchLike;
  private readonly now: () => Date;

  constructor(options: HttpOutboundAgentClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? defaultFetch;
    this.now = options.now ?? (() => new Date());
  }

  async invoke(request: OutboundInvokeRequest): Promise<OutboundInvokeResponse> {
    const startedAt = this.now();
    const { controller, cleanup, timedOut } = this.beginRequest(request);

    try {
      const response = await this.fetchImpl(request.url, {
        method: request.method,
        headers: this.buildHeaders(request),
        body: request.body,
        signal: controller.signal,
      });
      const body = await response.text();
      return {
        status: response.status,
        body,
        headers: collectHeaders(response),
        elapsed_ms: this.now().getTime() - startedAt.getTime(),
      };
    } catch (error) {
      throw this.translate(error, timedOut());
    } finally {
      cleanup();
    }
  }

  async openStream(request: OutboundInvokeRequest): Promise<AsyncIterable<OutboundStreamEvent>> {
    const { controller, cleanup, timedOut } = this.beginRequest(request);

    let response: FetchResponseLike;
    try {
      response = await this.fetchImpl(request.url, {
        method: request.method,
        headers: { Accept: "text/event-stream", ...this.buildHeaders(request) },
        body: request.body,
        signal: controller.signal,
      });
    } catch (error) {
      cleanup();
      throw this.translate(error, timedOut());
    }

    if (response.status < 200 || response.status >= 300) {
      cleanup();
      throw new Error(`upstream stream returned status ${String(response.status)}`);
    }
    if (response.body === null) {
      cleanup();
      throw new Error("upstream stream has no body");
    }

    const translate = (error: unknown): Error => this.translate(error, timedOut());
    return {
      async *[Symbol.asyncIterator](): AsyncIterator<OutboundStreamEvent> {
        try {
          for await (const event of parseSse(response.body as ByteStreamLike)) {
            yield event;
          }
        } catch (error) {
          throw translate(error);
        } finally {
          cleanup();
        }
      },
    };
  }

  cancel(request: {
    readonly url: string;
    readonly headers: Record<string, string>;
    readonly timeout_ms: number;
    readonly trace_id: string;
    readonly task_id: string;
  }): Promise<boolean> {
    void request.url;
    void request.headers;
    void request.timeout_ms;
    void request.trace_id;
    return Promise.resolve(this.abort(request.task_id));
  }

  cancelStream(request: {
    readonly url: string;
    readonly headers: Record<string, string>;
    readonly timeout_ms: number;
    readonly trace_id: string;
    readonly stream_id: string;
  }): Promise<boolean> {
    void request.url;
    void request.headers;
    void request.timeout_ms;
    void request.trace_id;
    return Promise.resolve(this.abort(request.stream_id));
  }

  // ------------------------------------------------------------------ 内部

  /** 中止在途请求；返回是否命中。 */
  private abort(key: string): boolean {
    const controller = this.inflight.get(key);
    if (controller === undefined) {
      return false;
    }
    this.inflight.delete(key);
    controller.abort();
    return true;
  }

  /**
   * 登记在途请求并挂上超时。
   *
   * 登记发生在**第一个 await 之前**——这样调用方拿到 promise 的那一刻，
   * 取消就已经可以命中它。
   */
  private beginRequest(request: OutboundInvokeRequest): {
    readonly controller: AbortController;
    readonly cleanup: () => void;
    readonly timedOut: () => boolean;
  } {
    const controller = new AbortController();
    const key = request.cancel_key;
    if (key !== undefined) {
      this.inflight.set(key, controller);
    }

    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      controller.abort();
    }, request.timeout_ms);
    // 定时器不应拖住进程退出（Node 的 `Timeout.unref`）。
    const unref = (timer as unknown as { unref?: () => void }).unref;
    if (typeof unref === "function") {
      unref.call(timer);
    }

    return {
      controller,
      cleanup: () => {
        clearTimeout(timer);
        if (key !== undefined) {
          this.inflight.delete(key);
        }
      },
      timedOut: () => expired,
    };
  }

  /**
   * 组装最终请求头。
   *
   * 凭证头由**应用层**拼好（`AgentInvocationService.buildRequest`），这里只补
   * 签名相关的两个头——签名必须用**最终**的 URL 与 body 计算，放在这里才不会
   * 与实际发出的请求脱节。
   */
  private buildHeaders(request: OutboundInvokeRequest): Record<string, string> {
    const headers: Record<string, string> = { ...request.headers };
    const secret = request.auth.secret;
    if (secret === undefined) {
      return headers;
    }
    // 凭证头：由实现拼装最终请求头（端口约定）——密钥不进应用层的 header 结构，
    // 只在这一步落到请求头上（ES-61：不出日志 / 审计 / 错误详情）。
    if (request.auth.header_name !== undefined) {
      headers[request.auth.header_name] = secret;
    } else {
      headers["Authorization"] = `Bearer ${secret}`;
    }
    const timestamp = unixSeconds(this.now());
    headers["X-Platform-Timestamp"] = timestamp;
    headers["X-Platform-Signature"] = buildOutboundSignature({
      secret,
      method: request.method,
      url: request.url,
      timestamp,
      body: request.body,
    });
    return headers;
  }

  /** 把传输层异常翻译成带明确语义的错误（应用层据此判 `30002` / `50002`）。 */
  private translate(error: unknown, timedOut: boolean): Error {
    if (error instanceof Error) {
      if (error.name === "AbortError") {
        return timedOut
          ? new Error("upstream request timeout")
          : new Error("upstream request aborted");
      }
      return error;
    }
    return new Error(String(error));
  }
}

/** 默认 fetch：Node 内置的全局 `fetch`。 */
const defaultFetch: FetchLike = async (url, init) => {
  const response = await fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
  });
  return response;
};

/** 一帧 SSE 事件（解析中的中间态）。 */
interface SseFrame {
  event: string;
  data: string[];
}

/**
 * 解析 SSE 字节流。
 *
 * 遵循 SSE 的行规则：
 *   - 空行 = 事件边界（`data` 非空才派发）；
 *   - 以 `:` 开头的行是注释，忽略；
 *   - `data:` 的多行用 `\n` 连接；
 *   - `event:` 给出事件名（缺省 `message`）。
 *
 * `data` 不是合法 JSON 时**抛错**——由应用层翻译成 `30015`
 * （协议违规），而不是悄悄塞一个空对象给客户端。
 */
async function* parseSse(body: ByteStreamLike): AsyncGenerator<OutboundStreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let frame: SseFrame = { event: "", data: [] };

  const dispatch = (): OutboundStreamEvent | null => {
    if (frame.data.length === 0) {
      frame = { event: "", data: [] };
      return null;
    }
    const payload = frame.data.join("\n");
    const name = frame.event === "" ? "message" : frame.event;
    frame = { event: "", data: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new Error(`stream frame data is not valid JSON: ${name}`);
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`stream frame data is not a JSON object: ${name}`);
    }
    return { event: name, data: parsed as Record<string, unknown> };
  };

  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      buffer += decoder.decode(chunk.value ?? new Uint8Array(), { stream: true });

      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const raw = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;

        if (line === "") {
          const event = dispatch();
          if (event !== null) {
            yield event;
          }
        } else if (!line.startsWith(":")) {
          const separator = line.indexOf(":");
          const field = separator < 0 ? line : line.slice(0, separator);
          let value = separator < 0 ? "" : line.slice(separator + 1);
          if (value.startsWith(" ")) {
            value = value.slice(1);
          }
          if (field === "event") {
            frame.event = value;
          } else if (field === "data") {
            frame.data.push(value);
          }
          // `id:` / `retry:` 对本契约无意义，忽略。
        }

        newlineIndex = buffer.indexOf("\n");
      }
    }

    // 末尾若还有未以空行收尾的内容，按 SSE 规则在流结束时派发一次。
    const tail = dispatch();
    if (tail !== null) {
      yield tail;
    }
  } finally {
    reader.releaseLock();
  }
}

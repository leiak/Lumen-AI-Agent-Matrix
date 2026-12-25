/**
 * 出站 HTTP 客户端（基础设施层）。
 *
 * 分层依据（工程规范 ES-12）：**只有**基础设施层可以碰 HTTP 客户端。
 *
 * ## 为什么自己包一层而不是直接用 `fetch`
 *
 * 三件事必须**只做一次**，否则每个适配器各写一遍就会漂移：
 *   ① **超时**：计时从"发起请求"开始，含建连与首字节（契约 §7.2）；
 *   ② **取消**：`AbortSignal` 必须与超时信号**合并**——
 *      `AbortSignal.any` 是标准做法，手写合并会漏掉"调用方先取消"的分支；
 *   ③ **耗时**：Adapter 的 `elapsed_ms` 与超时归因要用的是同一个计时。
 *
 * ## 为什么用全局 `fetch` 而不是 `node:http`
 *
 * Node 22 自带 `fetch`，且它同时支持 `AbortSignal` 与流式响应体——
 * 流式适配（NDJSON / SSE）要用到响应体的**流**，而 `fetch` 的
 * `body` 正是 `ReadableStream`。
 */

/** 一次出站 HTTP 请求。 */
export interface OutboundHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string | undefined;
  /** 取消信号（调用方取消）。 */
  readonly signal?: AbortSignal | undefined;
  /** 生效超时（毫秒）。 */
  readonly timeout_ms: number;
}

/** 一次出站 HTTP 响应。 */
export interface OutboundHttpResponse {
  readonly status: number;
  readonly body: string;
  /** 端到端耗时（毫秒）。 */
  readonly elapsed_ms: number;
  /** 响应体流（仅流式调用会用到；一次性调用为 `undefined`）。 */
  readonly stream?: ReadableStream<Uint8Array> | undefined;
}

/** 出站 HTTP 客户端端口。 */
export interface OutboundHttpClient {
  request(input: OutboundHttpRequest): Promise<OutboundHttpResponse>;
  /**
   * 打开一条**流式**响应（不把响应体读进内存）。
   *
   * 与 `request` 分开而不是加一个布尔开关：流式调用要的是**响应体的流**，
   * 一次性调用要的是**响应体的文本**。返回类型不同，就该有两个方法——
   * 否则调用方每次都要断言 `response.stream !== undefined`，
   * 而漏断言的后果是"拿到 undefined 然后在别处炸"。
   */
  openStream(input: OutboundHttpRequest): Promise<OutboundHttpResponse>;
}

/**
 * 基于全局 `fetch` 的实现。
 */
export class FetchOutboundHttpClient implements OutboundHttpClient {
  async request(input: OutboundHttpRequest): Promise<OutboundHttpResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, input.timeout_ms);

    const signals: AbortSignal[] = [controller.signal];
    if (input.signal !== undefined) {
      signals.push(input.signal);
    }
    const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);

    const startedAt = Date.now();
    try {
      const response = await fetch(input.url, {
        method: input.method,
        headers: input.headers,
        body: input.body,
        signal,
      });
      const body = await response.text();
      return {
        status: response.status,
        body,
        elapsed_ms: Date.now() - startedAt,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 打开一条**流式**响应（不把响应体读进内存）。
   *
   * 流式适配要逐块消费上游的 SSE / NDJSON；一次性读完再切分会把整段响应
   * 读进内存，且丢掉了"首字节到达时间"这个流式超时指标。
   *
   * **成功时不读响应体**——读了就把流消耗掉了，调用方拿到的会是空流。
   * 只有非 2xx 才把响应体读成文本：那条路径要的是错误原文，而不是流。
   */
  async openStream(input: OutboundHttpRequest): Promise<OutboundHttpResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, input.timeout_ms);

    const signals: AbortSignal[] = [controller.signal];
    if (input.signal !== undefined) {
      signals.push(input.signal);
    }
    const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);

    const startedAt = Date.now();
    try {
      const response = await fetch(input.url, {
        method: input.method,
        headers: input.headers,
        body: input.body,
        signal,
      });
      const stream = response.body ?? undefined;
      const failed = response.status < 200 || response.status >= 300;
      if (failed) {
        const body = stream === undefined ? "" : await new Response(stream).text();
        return {
          status: response.status,
          body,
          elapsed_ms: Date.now() - startedAt,
          stream: undefined,
        };
      }
      return {
        status: response.status,
        body: "",
        elapsed_ms: Date.now() - startedAt,
        stream,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 拼接 base_url 与 path（避免出现双斜杠）。 */
export function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}${suffix}`;
}

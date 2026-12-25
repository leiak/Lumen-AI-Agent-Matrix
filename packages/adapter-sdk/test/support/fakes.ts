/**
 * 适配运行时测试用的**假件**。
 *
 * ## 为什么自己造 HTTP 假件而不是起一个真实服务器
 *
 * 适配器的行为全部由**上游响应**决定（状态码、响应体、流式分块），
 * 与网络无关。起真实服务器会引入端口占用、时序抖动与"偶发失败"——
 * 这些都不是被测逻辑，却会让门禁变红。假件让每个用例精确控制上游。
 */

import type {
  Adapter,
  AdapterContext,
  AdapterRequest,
  AdapterResponse,
  AdapterStreamEvent,
} from "../../src/domain";
import type {
  OutboundHttpClient,
  OutboundHttpRequest,
  OutboundHttpResponse,
} from "../../src/infrastructure/outbound-http.client";

/** 一次出站调用的记录。 */
export interface RecordedCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
  readonly timeout_ms: number;
}

/** 假上游的响应描述。 */
export interface FakeResponse {
  readonly status: number;
  readonly body: string;
  /** 流式响应体；缺省表示"没有流"。 */
  readonly stream?: string | undefined;
}

/** 假上游的应答函数。 */
export type FakeResponder = (input: OutboundHttpRequest) => FakeResponse | Promise<FakeResponse>;

/** 假的出站 HTTP 客户端。 */
export class FakeOutboundHttpClient implements OutboundHttpClient {
  /** 已发生的调用（按顺序）。 */
  readonly calls: RecordedCall[] = [];

  constructor(private readonly responder: FakeResponder) {}

  async request(input: OutboundHttpRequest): Promise<OutboundHttpResponse> {
    this.calls.push(toRecorded(input));
    const response = await this.responder(input);
    return {
      status: response.status,
      body: response.body,
      elapsed_ms: 1,
    };
  }

  async openStream(input: OutboundHttpRequest): Promise<OutboundHttpResponse> {
    this.calls.push(toRecorded(input));
    const response = await this.responder(input);
    return {
      status: response.status,
      body: response.body,
      elapsed_ms: 1,
      stream: response.stream === undefined ? undefined : toStream(response.stream),
    };
  }
}

/** 把请求记成一条可断言的记录。 */
function toRecorded(input: OutboundHttpRequest): RecordedCall {
  return {
    url: input.url,
    method: input.method,
    headers: input.headers,
    body: input.body,
    timeout_ms: input.timeout_ms,
  };
}

/** 把字符串变成一个字节流。 */
export function toStream(text: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller): void {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
}

/** 造一个上下文。 */
export function makeContext(overrides: Partial<AdapterContext> = {}): AdapterContext {
  return {
    trace_id: "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
    request_id: "req_01HZY3K9MNPQRSTVWXYZ01234AB",
    tenant_id: "tnt_01HZY3K9MNPQRSTVWXYZ01234AB",
    project_id: "prj_01HZY3K9MNPQRSTVWXYZ01234AB",
    environment: "dev",
    agent_name: "demo-agent",
    agent_version: "1.0.0",
    capability: "review_contract",
    timeout_ms: 5_000,
    runtime: {
      protocol: "https",
      base_url: "https://upstream.example.com",
      invoke_path: "/invoke",
      health_path: "/healthz",
      streaming: false,
      async_task: false,
      timeout_ms: 5_000,
    },
    ...overrides,
  };
}

/** 造一个调用请求。 */
export function makeRequest(overrides: Partial<AdapterRequest> = {}): AdapterRequest {
  return {
    capability: "review_contract",
    input: { text: "hello" },
    options: { stream: false, async: false },
    ...overrides,
  };
}

/** 假 Adapter：按预设脚本作答。 */
export class FakeAdapter implements Adapter {
  constructor(
    private readonly handler: (
      req: AdapterRequest,
      ctx: AdapterContext,
    ) => Promise<AdapterResponse> | AdapterResponse,
  ) {}

  async invoke(req: AdapterRequest, ctx: AdapterContext): Promise<AdapterResponse> {
    return this.handler(req, ctx);
  }

  invokeStream(req: AdapterRequest, ctx: AdapterContext): AsyncIterable<AdapterStreamEvent> {
    return this.handler(req, ctx) as unknown as AsyncIterable<AdapterStreamEvent>;
  }

  async cancelTask(): Promise<void> {
    // 契约 §7.3：默认静默成功。
  }

  async healthProbe(): Promise<{ readonly healthy: boolean; readonly reason?: string }> {
    return { healthy: true };
  }
}

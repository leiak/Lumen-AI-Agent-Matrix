/**
 * `HttpOutboundAgentClient` —— 平台 → 智能体的 HTTP 出向客户端。
 *
 * 覆盖的契约：
 *   - `docs/security/auth-security.md` §6.3（平台 → 智能体的请求头与签名）；
 *   - `docs/contracts/stream-async.md` §2 / §3（SSE 事件序列与字段）、
 *     §5.1（客户端断开 → 取消上游）；
 *   - `docs/contracts/response-envelope.md` §2（智能体侧包络）；
 *   - ES-61 / A-14：**密钥明文**不得出现在错误信息里。
 *
 * 用例编号：TC-HTTP-CLIENT-1 ~ TC-HTTP-CLIENT-10。
 *
 * ## 为什么用注入的 fetch 而不是真服务器
 *
 * 客户端的职责边界是"把请求发出去、把响应读回来、正确地拆 SSE"。
 * 传输层行为（连接复用、TLS、代理）由 Node 的 fetch 负责，**不属于本文件要保证
 * 的契约**；而"请求头拼装 / SSE 拆帧 / 取消是否真的中止了在途请求"才是。
 * 真服务器联调由 `apps/api/test/live/` 下的联调检查覆盖。
 */

import { createHash, createHmac } from "node:crypto";

import {
  HttpOutboundAgentClient,
  type FetchLike,
  type FetchResponseLike,
} from "../../src/infrastructure/runtime/http-outbound-agent.client";
import type { OutboundInvokeRequest } from "../../src/application/runtime/outbound-agent.client";

const SECRET = "sk_live_ab12_00112233445566778899aabbccddeeff";

const URL_BASE = "http://agent.internal.example.com/v1/invoke";

/** 造一个出向请求。 */
function request(overrides: Partial<OutboundInvokeRequest> = {}): OutboundInvokeRequest {
  return {
    url: URL_BASE,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Platform-Request-Id": "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
      "X-Platform-Trace-Id": "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      "X-Platform-Agent-Id": "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      "X-Platform-Project-Id": "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      "X-Platform-Environment": "dev",
      "X-Platform-Capability": "review",
    },
    body: JSON.stringify({ capability: "review", input: {} }),
    timeout_ms: 30000,
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
    agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    environment: "dev",
    capability: "review",
    auth: { type: "none", header_name: undefined, secret: undefined },
    ...overrides,
  };
}

/** 一次被发出的请求（供断言）。 */
interface RecordedCall {
  readonly url: string;
  readonly init: {
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly body?: string;
    readonly signal?: AbortSignal;
  };
}

/** 记录调用并回放预置响应的假 fetch。 */
function fakeFetch(
  respond: (call: RecordedCall) => FetchResponseLike | Promise<FetchResponseLike>,
): { readonly fetchImpl: FetchLike; readonly calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const call: RecordedCall = { url, init };
    calls.push(call);
    return respond(call);
  };
  return { fetchImpl, calls };
}

/** 造一个纯文本响应。 */
function textResponse(status: number, body: string): FetchResponseLike {
  return {
    status,
    headers: fakeHeaders({ "content-type": "application/json" }),
    text: async () => body,
    body: null,
  };
}

/** 造一个 SSE 响应（`body` 是字节流）。 */
function sseResponse(chunks: readonly string[]): FetchResponseLike {
  const encoder = new TextEncoder();
  return {
    status: 200,
    headers: fakeHeaders({ "content-type": "text/event-stream" }),
    text: async () => chunks.join(""),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      },
    }),
  };
}

/** 造一个最小 `Headers`（真实 `Headers` 有 `entries()`，这里保持同一形状）。 */
function fakeHeaders(entries: Record<string, string>): {
  get(name: string): string | null;
  entries(): Iterable<[string, string]>;
} {
  const lowered = new Map(Object.entries(entries).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    get: (name: string) => lowered.get(name.toLowerCase()) ?? null,
    entries: () => lowered.entries(),
  };
}

describe("TC-HTTP-CLIENT-1 同步调用", () => {
  it("POST 到目标 URL，带全部请求头与请求体", async () => {
    const { fetchImpl, calls } = fakeFetch(() => textResponse(200, "{}"));
    const client = new HttpOutboundAgentClient({ fetchImpl });

    await client.invoke(request());

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(URL_BASE);
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers["X-Platform-Trace-Id"]).toBe("tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
    expect(calls[0]?.init.headers["X-Platform-Capability"]).toBe("review");
    expect(calls[0]?.init.body).toBe(JSON.stringify({ capability: "review", input: {} }));
  });

  it("返回状态码、响应体原文与耗时", async () => {
    const { fetchImpl } = fakeFetch(() => textResponse(200, '{"code":0}'));
    const client = new HttpOutboundAgentClient({ fetchImpl });

    const response = await client.invoke(request());

    expect(response.status).toBe(200);
    expect(response.body).toBe('{"code":0}');
    expect(response.elapsed_ms).toBeGreaterThanOrEqual(0);
    expect(response.headers["content-type"]).toBe("application/json");
  });
});

describe("TC-HTTP-CLIENT-2 非 2xx 由应用层归一化", () => {
  it("智能体返回 4xx / 5xx 时**不抛错**，把状态码交给上层", async () => {
    const { fetchImpl } = fakeFetch(() => textResponse(503, '{"code":30001}'));
    const client = new HttpOutboundAgentClient({ fetchImpl });

    const response = await client.invoke(request());

    expect(response.status).toBe(503);
    expect(response.body).toBe('{"code":30001}');
  });
});

describe("TC-HTTP-CLIENT-3 传输失败", () => {
  it("连接失败 → 抛错，且错误信息里**没有密钥明文**", async () => {
    const { fetchImpl } = fakeFetch(() => {
      throw new Error("connect ECONNREFUSED 10.0.0.1:8080");
    });
    const client = new HttpOutboundAgentClient({ fetchImpl });

    await expect(
      client.invoke(request({ auth: { type: "api_key", header_name: undefined, secret: SECRET } })),
    ).rejects.toThrow(/ECONNREFUSED/);

    const error = await client
      .invoke(request({ auth: { type: "api_key", header_name: undefined, secret: SECRET } }))
      .then(
        () => undefined,
        (caught: unknown) => caught as Error,
      );
    expect(error?.message).not.toContain(SECRET);
  });
});

describe("TC-HTTP-CLIENT-4 超时", () => {
  it("超时 → 抛出的错误信息含 timeout（应用层据此判 30002）", async () => {
    const { fetchImpl } = fakeFetch(async (call) => {
      await new Promise<void>((_resolve, reject) => {
        call.init.signal?.addEventListener("abort", () => {
          reject(new Error("upstream request timeout"));
        });
      });
      throw new Error("unreachable");
    });
    const client = new HttpOutboundAgentClient({ fetchImpl });

    await expect(client.invoke(request({ timeout_ms: 5 }))).rejects.toThrow(/timeout/i);
  });
});

describe("TC-HTTP-CLIENT-5 流式调用", () => {
  it("按顺序产出 SSE 事件，data 解析成对象", async () => {
    const { fetchImpl } = fakeFetch(() =>
      sseResponse([
        'event: start\ndata: {"trace_id":"tr_1","span_id":"sp_1"}\n\n',
        'event: delta\ndata: {"trace_id":"tr_1","span_id":"sp_1","seq":1,"content":"审阅"}\n\n',
        'event: end\ndata: {"trace_id":"tr_1","span_id":"sp_1"}\n\n',
      ]),
    );
    const client = new HttpOutboundAgentClient({ fetchImpl });

    const stream = await client.openStream(request());
    const events: { event: string; data: Record<string, unknown> }[] = [];
    for await (const item of stream) {
      events.push(item);
    }

    expect(events.map((item) => item.event)).toEqual(["start", "delta", "end"]);
    expect(events[1]?.data["seq"]).toBe(1);
    expect(events[1]?.data["content"]).toBe("审阅");
  });

  it("请求带 Accept: text/event-stream", async () => {
    const { fetchImpl, calls } = fakeFetch(() => sseResponse([]));
    const client = new HttpOutboundAgentClient({ fetchImpl });

    await client.openStream(request());

    expect(calls[0]?.init.headers["Accept"]).toBe("text/event-stream");
  });

  it("多行 data 拼接后解析；注释行（以 : 开头）被忽略", async () => {
    const { fetchImpl } = fakeFetch(() =>
      sseResponse([': keep-alive\nevent: delta\ndata: {"seq":1,\ndata: "content":"多行"}\n\n']),
    );
    const client = new HttpOutboundAgentClient({ fetchImpl });

    const stream = await client.openStream(request());
    const events: { event: string; data: Record<string, unknown> }[] = [];
    for await (const item of stream) {
      events.push(item);
    }

    expect(events).toHaveLength(1);
    expect(events[0]?.data["seq"]).toBe(1);
    expect(events[0]?.data["content"]).toBe("多行");
  });
});

describe("TC-HTTP-CLIENT-6 取消在途请求", () => {
  it("cancelStream 中止对应的在途请求并返回 true", async () => {
    const { fetchImpl } = fakeFetch(async (call) => {
      await new Promise<void>((_resolve, reject) => {
        call.init.signal?.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      });
      throw new Error("unreachable");
    });
    const client = new HttpOutboundAgentClient({ fetchImpl });

    const pending = client.openStream(request({ cancel_key: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8" }));
    // 等开流请求真正发出（fetch 已被调用）再取消。
    await new Promise((resolve) => setTimeout(resolve, 0));

    const delivered = await client.cancelStream({
      url: URL_BASE,
      headers: {},
      timeout_ms: 1000,
      trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      stream_id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    });

    expect(delivered).toBe(true);
    await expect(pending).rejects.toThrow();
  });

  it("没有对应的在途请求 → false（不抛错）", async () => {
    const client = new HttpOutboundAgentClient({
      fetchImpl: fakeFetch(() => textResponse(200, "{}")).fetchImpl,
    });

    const delivered = await client.cancelStream({
      url: URL_BASE,
      headers: {},
      timeout_ms: 1000,
      trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      stream_id: "call_unknown",
    });

    expect(delivered).toBe(false);
  });

  it("cancel（任务）中止对应的在途请求并返回 true", async () => {
    const { fetchImpl } = fakeFetch(async (call) => {
      await new Promise<void>((_resolve, reject) => {
        call.init.signal?.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      });
      throw new Error("unreachable");
    });
    const client = new HttpOutboundAgentClient({ fetchImpl });

    const pending = client.invoke(request({ cancel_key: "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8" }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const delivered = await client.cancel({
      url: URL_BASE,
      headers: {},
      timeout_ms: 1000,
      trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      task_id: "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    });

    expect(delivered).toBe(true);
    await expect(pending).rejects.toThrow();
  });
});

describe("TC-HTTP-CLIENT-7 出向签名", () => {
  it("带密钥时补 X-Platform-Timestamp 与 X-Platform-Signature", async () => {
    const { fetchImpl, calls } = fakeFetch(() => textResponse(200, "{}"));
    const client = new HttpOutboundAgentClient({
      fetchImpl,
      now: () => new Date("2026-12-12T10:00:00.000Z"),
    });

    await client.invoke(
      request({ auth: { type: "api_key", header_name: undefined, secret: SECRET } }),
    );

    const headers = calls[0]?.init.headers ?? {};
    expect(headers["X-Platform-Timestamp"]).toBe("1797069600");
    expect(headers["X-Platform-Signature"]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("签名 = HMAC-SHA256(密钥, 规范串)，规范串固定为 方法\\n目标\\n时间戳\\nbody 摘要", async () => {
    const { fetchImpl, calls } = fakeFetch(() => textResponse(200, "{}"));
    const client = new HttpOutboundAgentClient({
      fetchImpl,
      now: () => new Date("2026-12-12T10:00:00.000Z"),
    });

    const body = JSON.stringify({ capability: "review", input: {} });
    await client.invoke(
      request({
        body,
        auth: { type: "api_key", header_name: undefined, secret: SECRET },
      }),
    );

    const expected = createHmac("sha256", SECRET)
      .update(
        ["POST", "/v1/invoke", "1797069600", createHash("sha256").update(body).digest("hex")].join(
          "\n",
        ),
      )
      .digest("hex");

    expect(calls[0]?.init.headers["X-Platform-Signature"]).toBe(expected);
  });

  it("auth.type=none → 不带签名头", async () => {
    const { fetchImpl, calls } = fakeFetch(() => textResponse(200, "{}"));
    const client = new HttpOutboundAgentClient({ fetchImpl });

    await client.invoke(request());

    expect(calls[0]?.init.headers["X-Platform-Signature"]).toBeUndefined();
    expect(calls[0]?.init.headers["X-Platform-Timestamp"]).toBeUndefined();
  });
});

describe("TC-HTTP-CLIENT-8 凭证注入", () => {
  it("api_key 且未声明 header 名 → Authorization: Bearer <密钥>", async () => {
    const { fetchImpl, calls } = fakeFetch(() => textResponse(200, "{}"));
    const client = new HttpOutboundAgentClient({ fetchImpl });

    await client.invoke(
      request({ auth: { type: "api_key", header_name: undefined, secret: SECRET } }),
    );

    expect(calls[0]?.init.headers["Authorization"]).toBe(`Bearer ${SECRET}`);
  });

  it("api_key 且声明了 header 名 → 用自定义头", async () => {
    const { fetchImpl, calls } = fakeFetch(() => textResponse(200, "{}"));
    const client = new HttpOutboundAgentClient({ fetchImpl });

    await client.invoke(
      request({ auth: { type: "api_key", header_name: "X-Agent-Key", secret: SECRET } }),
    );

    expect(calls[0]?.init.headers["X-Agent-Key"]).toBe(SECRET);
    expect(calls[0]?.init.headers["Authorization"]).toBeUndefined();
  });
});

/**
 * **畸形上游**的健壮性测试。
 *
 * ## 为什么要有这一组
 *
 * 适配器面对的是**别人写的上游**。上游可能返回 `null`、可能返回数组、
 * 可能返回 `{"code": {"nested": true}}`、可能给一个没有 `choices` 的响应。
 *
 * 这些输入**不能**让适配器崩掉——崩掉意味着整个 Agent 调用进程挂掉，
 * 而正确的行为是把它收敛成一条**失败包络**（`30005` 或 `30004`）。
 *
 * 契约 §6.3 规则 6「不得吞码」的反面是：也不得**因为看不懂上游就抛异常**。
 *
 * 用例编号：TC-ADAPTER-ROBUST-1 ~ TC-ADAPTER-ROBUST-6。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import {
  adapterFailureEnvelope,
  adapterSuccessEnvelope,
  failureMessage,
  injectCredential,
  isCredentialUsable,
  translateUpstreamFailure,
  type AdapterContext,
  type AdapterStreamEvent,
} from "../src/domain";
import { AdapterStreamService, createAdapterRegistry } from "../src/application";
import { LegacyRestAdapter } from "../src/infrastructure/legacy-rest.adapter";
import { OpenAiCompatAdapter } from "../src/infrastructure/openai-compat.adapter";

import {
  FakeOutboundHttpClient,
  makeContext,
  makeRequest,
  type FakeResponse,
} from "./support/fakes";

/** 各种畸形响应体。 */
const WEIRD_BODIES: readonly string[] = [
  "",
  "null",
  "[]",
  "[1,2,3]",
  '"字符串"',
  "123",
  "true",
  "{}",
  '{"code":null}',
  '{"code":{}}',
  '{"code":[]}',
  '{"code":"0"}',
  '{"code":"10001"}',
  '{"code":"99999"}',
  '{"code":10001}',
  '{"code":99999}',
  '{"data":null}',
  '{"data":[1,2]}',
  '{"error":"boom"}',
  '{"error":{"type":123}}',
  '{"error":{"code":500}}',
  '{"error":{"code":"E1"}}',
  '{"choices":[]}',
  '{"choices":[null]}',
  '{"choices":[1]}',
  '{"choices":[{}]}',
  '{"choices":[{"message":null}]}',
  '{"choices":[{"message":{}}]}',
  '{"choices":[{"message":{"content":123}}]}',
  '{"choices":[{"delta":"x"}]}',
  '{"usage":"none"}',
  '{"usage":[]}',
];

/** 造一个 `legacy-rest` 适配器。 */
function makeLegacy(responder: () => FakeResponse): {
  readonly adapter: LegacyRestAdapter;
  readonly ctx: (overrides?: Partial<AdapterContext>) => AdapterContext;
} {
  const http = new FakeOutboundHttpClient(responder);
  return {
    adapter: new LegacyRestAdapter("legacy-rest", http),
    ctx: (overrides = {}) =>
      makeContext({
        adapter_config: { routes: [{ capability: "review_contract", path: "/review" }] },
        ...overrides,
      }),
  };
}

/** 造一个 `openai-compat` 适配器。 */
function makeOpenAi(responder: () => FakeResponse): {
  readonly adapter: OpenAiCompatAdapter;
  readonly http: FakeOutboundHttpClient;
  readonly ctx: (overrides?: Partial<AdapterContext>) => AdapterContext;
} {
  const http = new FakeOutboundHttpClient(responder);
  return {
    adapter: new OpenAiCompatAdapter("openai-compat", http),
    http,
    ctx: (overrides = {}) => makeContext({ adapter_config: { model: "m" }, ...overrides }),
  };
}

describe("畸形上游的健壮性", () => {
  describe("TC-ADAPTER-ROBUST-1 legacy-rest 不因畸形响应崩溃", () => {
    it.each(WEIRD_BODIES)("响应体 %j 被收敛成包络", async (body) => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 200, body }));
      const response = await adapter.invoke(makeRequest(), ctx());
      expect(typeof response.envelope.code).toBe("number");
      expect(response.envelope.trace_id).toBe(ctx().trace_id);
    });

    it.each(WEIRD_BODIES)("错误响应体 %j 被收敛成失败包络", async (body) => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 500, body }));
      const response = await adapter.invoke(makeRequest(), ctx());
      expect(response.envelope.code).not.toBe(ERROR_CODES.OK);
      expect(response.envelope.data).toBeNull();
    });
  });

  describe("TC-ADAPTER-ROBUST-2 legacy-rest 的畸形 adapter_config 不崩溃", () => {
    const WEIRD_CONFIGS: readonly unknown[] = [
      undefined,
      null,
      "not-an-object",
      [],
      { routes: "not-an-array" },
      { routes: [null] },
      { routes: [[]] },
      { routes: [{}] },
      { routes: [{ capability: 1, path: 2 }] },
      { routes: [{ capability: "review_contract" }] },
      { routes: [{ capability: "review_contract", path: "/r", field_map: "x" }] },
      { routes: [{ capability: "review_contract", path: "/r", field_map: { a: 1 } }] },
      { routes: [{ capability: "review_contract", path: "/r", headers: [] }] },
      { routes: [{ capability: "review_contract", path: "/r", method: 7 }] },
      { error_map: "x" },
      { error_map: { a: "b" } },
      { delta_field: 7 },
      { routes: [{ capability: "review_contract", path: "/r", method: "PUT" }] },
    ];

    it.each(WEIRD_CONFIGS)("adapter_config %j 被安全降级", async (config) => {
      const { adapter } = makeLegacy(() => ({ status: 200, body: '{"code":0}' }));
      const response = await adapter.invoke(
        makeRequest(),
        makeContext({ adapter_config: config as Record<string, unknown> | undefined }),
      );
      expect(typeof response.envelope.code).toBe("number");
    });
  });

  describe("TC-ADAPTER-ROBUST-3 legacy-rest 的畸形流不崩溃", () => {
    const WEIRD_STREAMS: readonly string[] = [
      "",
      "\n\n\n",
      "not-json\n",
      "null\n",
      "[]\n",
      '"x"\n',
      '{"content":123}\n',
      '{"other":"x"}\n',
      '{"content":"a"}\nnot-json\n',
    ];

    it.each(WEIRD_STREAMS)("流 %j 以终态事件收尾", async (stream) => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 200, body: "", stream }));
      const events: AdapterStreamEvent[] = [];
      for await (const event of adapter.invokeStream(makeRequest(), ctx())) {
        events.push(event);
      }
      const last = events[events.length - 1];
      expect(["end", "error"]).toContain(last?.event);
    });

    it("上游非 2xx → error 事件带平台码", async () => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 401, body: "nope" }));
      const events: AdapterStreamEvent[] = [];
      for await (const event of adapter.invokeStream(makeRequest(), ctx())) {
        events.push(event);
      }
      const last = events[events.length - 1];
      expect(last?.event).toBe("error");
      expect(last?.data.code).toBe(ERROR_CODES.CREDENTIAL_INVALID);
    });

    it("上游没有响应流 → error 事件", async () => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 200, body: "x" }));
      const events: AdapterStreamEvent[] = [];
      for await (const event of adapter.invokeStream(makeRequest(), ctx())) {
        events.push(event);
      }
      const last = events[events.length - 1];
      expect(last?.event).toBe("error");
      expect(last?.data.code).toBe(ERROR_CODES.ADAPTER_ERROR);
    });
  });

  describe("TC-ADAPTER-ROBUST-4 openai-compat 不因畸形响应崩溃", () => {
    it.each(WEIRD_BODIES)("响应体 %j 被收敛成包络", async (body) => {
      const { adapter, ctx } = makeOpenAi(() => ({ status: 200, body }));
      const response = await adapter.invoke(makeRequest({ input: { text: "hi" } }), ctx());
      expect(typeof response.envelope.code).toBe("number");
    });

    it.each(WEIRD_BODIES)("错误响应体 %j 被收敛成失败包络", async (body) => {
      const { adapter, ctx } = makeOpenAi(() => ({ status: 400, body }));
      const response = await adapter.invoke(makeRequest({ input: { text: "hi" } }), ctx());
      expect(response.envelope.code).not.toBe(ERROR_CODES.OK);
      expect(response.envelope.data).toBeNull();
    });
  });

  describe("TC-ADAPTER-ROBUST-5 openai-compat 的畸形消息输入 → 30004", () => {
    const WEIRD_INPUTS: readonly unknown[] = [
      { messages: "not-an-array" },
      { messages: [1] },
      { messages: [null] },
      { messages: [[]] },
      { messages: [{ role: "user" }] },
      { messages: [{ role: 1, content: 2 }] },
    ];

    it.each(WEIRD_INPUTS)("input %j 被收敛成失败包络", async (input) => {
      const { adapter, ctx } = makeOpenAi(() => ({ status: 200, body: "{}" }));
      const response = await adapter.invoke(
        makeRequest({ input: input as Record<string, unknown> }),
        ctx(),
      );
      expect(response.envelope.code).toBe(ERROR_CODES.ADAPTER_ERROR);
    });

    it("字符串形态的消息被映射成单条消息", async () => {
      const { adapter, http, ctx } = makeOpenAi(() => ({ status: 200, body: "{}" }));
      await adapter.invoke(makeRequest({ input: { messages: ["hello"] } }), ctx());
      const body = JSON.parse(http.calls[0]?.body ?? "{}");
      expect(body.messages).toEqual([{ role: "user", content: "hello" }]);
    });
  });

  describe("TC-ADAPTER-ROBUST-6 openai-compat 的畸形流不崩溃", () => {
    const WEIRD_STREAMS: readonly string[] = [
      "",
      "data: not-json\n\n",
      "data: null\n\n",
      "data: {}\n\n",
      'data: {"choices":[]}\n\n',
      'data: {"choices":[null]}\n\n',
      'data: {"choices":[{}]}\n\n',
      'data: {"choices":[{"delta":null}]}\n\n',
      'data: {"choices":[{"delta":{}}]}\n\n',
      'data: {"choices":[{"delta":{"content":123}}]}\n\n',
      'data: {"usage":"x"}\n\n',
      'data: {"error":"x"}\n\n',
      'data: {"error":{}}\n\n',
      "data: [DONE]\n\n",
      ": ping\n\n",
    ];

    it.each(WEIRD_STREAMS)("流 %j 以终态事件收尾", async (stream) => {
      const { adapter, ctx } = makeOpenAi(() => ({ status: 200, body: "", stream }));
      const events: AdapterStreamEvent[] = [];
      for await (const event of adapter.invokeStream(makeRequest(), ctx())) {
        events.push(event);
      }
      const last = events[events.length - 1];
      expect(["end", "error"]).toContain(last?.event);
    });

    it("上游非 2xx → error 事件带平台码", async () => {
      const { adapter, ctx } = makeOpenAi(() => ({ status: 401, body: "nope" }));
      const events: AdapterStreamEvent[] = [];
      for await (const event of adapter.invokeStream(makeRequest(), ctx())) {
        events.push(event);
      }
      const last = events[events.length - 1];
      expect(last?.event).toBe("error");
      expect(last?.data.code).toBe(ERROR_CODES.CREDENTIAL_INVALID);
    });

    it("上游没有响应流 → error 事件", async () => {
      const { adapter, ctx } = makeOpenAi(() => ({ status: 200, body: "x" }));
      const events: AdapterStreamEvent[] = [];
      for await (const event of adapter.invokeStream(makeRequest(), ctx())) {
        events.push(event);
      }
      const last = events[events.length - 1];
      expect(last?.event).toBe("error");
      expect(last?.data.code).toBe(ERROR_CODES.ADAPTER_ERROR);
    });
  });
});

describe("归一化层的畸形事件", () => {
  it("上游重复的 start 事件被丢弃", async () => {
    const registry = createAdapterRegistry();
    registry.register(
      {
        id: "dup-start",
        version: "1.0.0",
        display_name: "重复 start",
        capabilities: {
          invoke: true,
          stream: true,
          async_task: false,
          cancel: false,
          health: true,
        },
      },
      {
        invoke: async () => {
          throw new Error("not used");
        },
        invokeStream: () =>
          (async function* (): AsyncGenerator<AdapterStreamEvent> {
            yield { event: "start", data: { trace_id: "t", span_id: "s" } };
            yield { event: "ping", data: { trace_id: "t", span_id: "s" } };
            yield { event: "end", data: { trace_id: "t", span_id: "s" } };
          })(),
        cancelTask: async () => undefined,
        healthProbe: async () => ({ healthy: true }),
      },
    );
    const service = new AdapterStreamService(registry);
    const outcome = await service.openStream({
      profile_id: "dup-start",
      request: makeRequest(),
      context: makeContext(),
    });
    const events: AdapterStreamEvent[] = [];
    for await (const event of outcome.events) {
      events.push(event);
    }
    expect(events.map((event) => event.event)).toEqual(["start", "ping", "end"]);
  });
});

describe("领域层的边界", () => {
  it("失败包络的 code 不能是 0", () => {
    expect(() => adapterFailureEnvelope(ERROR_CODES.OK, makeContext())).toThrow(/不能是 0/);
  });

  it("未知平台码回落到通用文案", () => {
    expect(failureMessage(999_999)).toBe("adapter error");
    const envelope = adapterFailureEnvelope(999_999, makeContext());
    expect(envelope.message).toBe("adapter error");
    expect(envelope.details).toBeUndefined();
  });

  it("成功包络不带 details", () => {
    const envelope = adapterSuccessEnvelope({ a: 1 }, makeContext());
    expect("details" in envelope).toBe(false);
  });

  it("oauth2 凭证带 Bearer 前缀", () => {
    const headers = injectCredential({}, { type: "oauth2", value: "tok" });
    expect(headers["Authorization"]).toBe("Bearer tok");
  });

  it("mtls 凭证不落请求头", () => {
    const headers = injectCredential({ "X-Trace": "1" }, { type: "mtls", ca_ref: "ca_1" });
    expect(headers).toEqual({ "X-Trace": "1" });
  });

  it("声明了类型却没有值的凭证被忽略", () => {
    const headers = injectCredential({}, { type: "api_key", header: "X-Key" });
    expect(headers["X-Key"]).toBeUndefined();
  });

  it("凭证可用性判定", () => {
    expect(isCredentialUsable(undefined)).toBe(false);
    expect(isCredentialUsable({ type: "none" })).toBe(true);
    expect(isCredentialUsable({ type: "mtls", ca_ref: "ca_1" })).toBe(true);
    expect(isCredentialUsable({ type: "mtls" })).toBe(false);
    expect(isCredentialUsable({ type: "api_key", value: "" })).toBe(false);
  });

  it("字符串形态的平台码被原样透传", () => {
    const failure = translateUpstreamFailure({
      status: 200,
      body: { code: String(ERROR_CODES.INVALID_PARAM) },
      adapter_type: "demo",
    });
    expect(failure.code).toBe(ERROR_CODES.INVALID_PARAM);
  });

  it("字符串形态的未知码按私有码处理", () => {
    const failure = translateUpstreamFailure({
      status: 200,
      body: { code: "99999" },
      adapter_type: "demo",
    });
    expect(failure.code).toBe(ERROR_CODES.ADAPTER_ERROR);
  });

  it("error_map 里的值不是已知平台码时不生效", () => {
    const failure = translateUpstreamFailure({
      status: 200,
      body: { code: "E1" },
      error_map: { E1: 999_999 },
      adapter_type: "demo",
    });
    expect(failure.code).toBe(ERROR_CODES.ADAPTER_ERROR);
  });

  it("未列举的 4xx 落到 10001", () => {
    const failure = translateUpstreamFailure({ status: 418, adapter_type: "demo" });
    expect(failure.code).toBe(ERROR_CODES.INVALID_PARAM);
  });

  it("OpenAI 形态的 error.code 走私有码路径", () => {
    const mapped = translateUpstreamFailure({
      status: 500,
      body: { error: { code: "E7" } },
      error_map: { E7: ERROR_CODES.RATE_LIMITED },
      adapter_type: "demo",
    });
    expect(mapped.code).toBe(ERROR_CODES.RATE_LIMITED);

    const unmapped = translateUpstreamFailure({
      status: 500,
      body: { error: { code: 77 } },
      adapter_type: "demo",
    });
    expect(unmapped.code).toBe(ERROR_CODES.ADAPTER_ERROR);
  });
});

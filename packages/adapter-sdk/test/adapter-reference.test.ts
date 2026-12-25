/**
 * 参考 Profile 实现测试：① `legacy-rest`、② `openai-compat`。
 *
 * 覆盖的契约：
 *   - `docs/contracts/adapter-contract.md` §5.1（HTTP REST 存量接口的映射方式）
 *   - §5.2（OpenAI 兼容接口的映射方式）
 *   - §6.2 / §6.3（错误翻译）
 *   - §3.1（Profile 标识规则）
 *
 * 用例编号：TC-ADAPTER-REF-1 ~ TC-ADAPTER-REF-7。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { isValidAdapterId, type AdapterContext } from "../src/domain";
import { AdapterStreamService, createAdapterRegistry } from "../src/application";
import {
  FakeOutboundHttpClient,
  makeContext,
  makeRequest,
  type FakeResponse,
} from "./support/fakes";

import { LegacyRestAdapter } from "../src/infrastructure/legacy-rest.adapter";
import { OpenAiCompatAdapter } from "../src/infrastructure/openai-compat.adapter";
import {
  LEGACY_REST_PROFILE,
  OPENAI_COMPAT_PROFILE,
  REFERENCE_PROFILES,
  createReferenceAdapters,
} from "../src/infrastructure/reference-profiles";

/** `legacy-rest` 的 `adapter_config` 形状。 */
interface LegacyConfig {
  readonly routes: readonly {
    readonly capability: string;
    readonly path: string;
    readonly method?: string;
    readonly field_map?: Readonly<Record<string, string>>;
    readonly headers?: Readonly<Record<string, string>>;
  }[];
  readonly error_map?: Readonly<Record<string, number>>;
  readonly delta_field?: string;
}

/** `openai-compat` 的 `adapter_config` 形状。 */
interface OpenAiConfig {
  readonly model?: string;
  readonly models?: Readonly<Record<string, string>>;
  readonly invoke_path?: string;
  readonly messages_map?: Readonly<Record<string, string>>;
  readonly error_map?: Readonly<Record<string, number>>;
}

/** 带 `adapter_config` 的上下文构造器。 */
type ContextBuilder = (overrides?: Partial<AdapterContext>) => AdapterContext;

/** 造一个 `legacy-rest` 适配器。 */
function makeLegacy(
  responder: () => FakeResponse,
  config: LegacyConfig = { routes: [{ capability: "review_contract", path: "/review" }] },
): {
  readonly adapter: LegacyRestAdapter;
  readonly http: FakeOutboundHttpClient;
  readonly ctx: ContextBuilder;
} {
  const http = new FakeOutboundHttpClient(responder);
  const ctx: ContextBuilder = (overrides = {}) =>
    makeContext({ adapter_config: { ...config }, ...overrides });
  return { adapter: new LegacyRestAdapter("legacy-rest", http), http, ctx };
}

/** 造一个 `openai-compat` 适配器。 */
function makeOpenAi(
  responder: () => FakeResponse,
  config: OpenAiConfig = { model: "gpt-x" },
): {
  readonly adapter: OpenAiCompatAdapter;
  readonly http: FakeOutboundHttpClient;
  readonly ctx: ContextBuilder;
} {
  const http = new FakeOutboundHttpClient(responder);
  const ctx: ContextBuilder = (overrides = {}) =>
    makeContext({ adapter_config: { ...config }, ...overrides });
  return { adapter: new OpenAiCompatAdapter("openai-compat", http), http, ctx };
}

describe("参考 Profile 实现", () => {
  describe("TC-ADAPTER-REF-1 Profile 标识与能力声明（§3.1）", () => {
    it("两个参考 Profile 的标识合法且互不相同", () => {
      expect(isValidAdapterId(LEGACY_REST_PROFILE.id)).toBe(true);
      expect(isValidAdapterId(OPENAI_COMPAT_PROFILE.id)).toBe(true);
      expect(LEGACY_REST_PROFILE.id).not.toBe(OPENAI_COMPAT_PROFILE.id);
      expect(REFERENCE_PROFILES).toHaveLength(2);
    });

    it("参考 Profile 都提供 config_schema", () => {
      expect(LEGACY_REST_PROFILE.config_schema).toBeDefined();
      expect(OPENAI_COMPAT_PROFILE.config_schema).toBeDefined();
    });

    it("createReferenceAdapters 产出与 Profile 一一对应的实现", () => {
      const http = new FakeOutboundHttpClient(() => ({ status: 200, body: "{}" }));
      const pairs = createReferenceAdapters(http);
      expect(pairs).toHaveLength(2);
      expect(pairs[0]?.profile.id).toBe("legacy-rest");
      expect(pairs[1]?.profile.id).toBe("openai-compat");
    });
  });

  describe("TC-ADAPTER-REF-2 legacy-rest 调用与映射（§5.1）", () => {
    it("成功时构造 code=0 的平台包络", async () => {
      const { adapter, ctx } = makeLegacy(() => ({
        status: 200,
        body: JSON.stringify({ code: 0, data: { verdict: "ok" } }),
      }));
      const response = await adapter.invoke(makeRequest(), ctx());
      expect(response.envelope.code).toBe(ERROR_CODES.OK);
      expect(response.envelope.data).toEqual({ verdict: "ok" });
    });

    it("没有 code 字段时整个 body 作为业务数据", async () => {
      const { adapter, ctx } = makeLegacy(() => ({
        status: 200,
        body: JSON.stringify({ verdict: "ok" }),
      }));
      const response = await adapter.invoke(makeRequest(), ctx());
      expect(response.envelope.code).toBe(ERROR_CODES.OK);
      expect(response.envelope.data).toEqual({ verdict: "ok" });
    });

    it("field_map 只送映射表里的字段，并换成上游字段名", async () => {
      const { adapter, http, ctx } = makeLegacy(() => ({
        status: 200,
        body: JSON.stringify({ code: 0 }),
      }));
      await adapter.invoke(
        makeRequest({ input: { text: "hello", secret: "leak" } }),
        ctx({
          adapter_config: {
            routes: [
              {
                capability: "review_contract",
                path: "/review",
                field_map: { text: "content" },
              },
            ],
          },
        }),
      );
      expect(JSON.parse(http.calls[0]?.body ?? "{}")).toEqual({ content: "hello" });
    });

    it("映射表声明的字段缺失 → 30004", async () => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 200, body: "{}" }));
      const response = await adapter.invoke(
        makeRequest({ input: {} }),
        ctx({
          adapter_config: {
            routes: [
              { capability: "review_contract", path: "/review", field_map: { text: "content" } },
            ],
          },
        }),
      );
      expect(response.envelope.code).toBe(ERROR_CODES.ADAPTER_ERROR);
    });

    it("能力没有配置路由 → 30004", async () => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 200, body: "{}" }));
      const response = await adapter.invoke(makeRequest({ capability: "other_capability" }), ctx());
      expect(response.envelope.code).toBe(ERROR_CODES.ADAPTER_ERROR);
    });

    it("凭证被注入到声明的请求头", async () => {
      const { adapter, http, ctx } = makeLegacy(() => ({ status: 200, body: "{}" }));
      await adapter.invoke(
        makeRequest(),
        ctx({ credential: { type: "api_key", header: "X-Api-Key", value: "secret" } }),
      );
      expect(http.calls[0]?.headers["X-Api-Key"]).toBe("secret");
    });

    it("traceparent 与幂等键被透传", async () => {
      const { adapter, http, ctx } = makeLegacy(() => ({ status: 200, body: "{}" }));
      await adapter.invoke(
        makeRequest({ options: { stream: false, async: false, idempotency_key: "idem-1" } }),
        ctx({ traceparent: "00-abc-def-01" }),
      );
      expect(http.calls[0]?.headers["traceparent"]).toBe("00-abc-def-01");
      expect(http.calls[0]?.headers["Idempotency-Key"]).toBe("idem-1");
    });
  });

  describe("TC-ADAPTER-REF-3 legacy-rest 错误翻译（§6.2 / §6.3）", () => {
    it("上游 401 → 20003", async () => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 401, body: "unauthorized" }));
      const response = await adapter.invoke(makeRequest(), ctx());
      expect(response.envelope.code).toBe(ERROR_CODES.CREDENTIAL_INVALID);
      expect(response.envelope.data).toBeNull();
    });

    it("上游 429 → 10006", async () => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 429, body: "slow down" }));
      const response = await adapter.invoke(makeRequest(), ctx());
      expect(response.envelope.code).toBe(ERROR_CODES.RATE_LIMITED);
    });

    it("上游 200 + 私有业务码 → 按 error_map 翻译", async () => {
      const { adapter, ctx } = makeLegacy(() => ({
        status: 200,
        body: JSON.stringify({ code: "E42", message: "boom" }),
      }));
      const response = await adapter.invoke(
        makeRequest(),
        ctx({
          adapter_config: {
            routes: [{ capability: "review_contract", path: "/review" }],
            error_map: { E42: ERROR_CODES.RATE_LIMITED },
          },
        }),
      );
      expect(response.envelope.code).toBe(ERROR_CODES.RATE_LIMITED);
      expect(response.envelope.details?.["upstream_code"]).toBe("E42");
    });

    it("上游 200 + 未声明的私有码 → 30004", async () => {
      const { adapter, ctx } = makeLegacy(() => ({
        status: 200,
        body: JSON.stringify({ code: "E99" }),
      }));
      const response = await adapter.invoke(makeRequest(), ctx());
      expect(response.envelope.code).toBe(ERROR_CODES.ADAPTER_ERROR);
    });

    it("上游 200 + 数字私有码 → 同样按映射表翻译", async () => {
      const { adapter, ctx } = makeLegacy(() => ({
        status: 200,
        body: JSON.stringify({ code: 4041 }),
      }));
      const response = await adapter.invoke(
        makeRequest(),
        ctx({
          adapter_config: {
            routes: [{ capability: "review_contract", path: "/review" }],
            error_map: { 4041: ERROR_CODES.CREDENTIAL_INVALID },
          },
        }),
      );
      expect(response.envelope.code).toBe(ERROR_CODES.CREDENTIAL_INVALID);
    });

    it("上游返回非 JSON → 30005", async () => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 200, body: "<html>oops</html>" }));
      const response = await adapter.invoke(makeRequest(), ctx());
      expect(response.envelope.code).toBe(ERROR_CODES.AGENT_BAD_RESPONSE);
    });

    it("失败包络的 message 取码表英文短描述，不透传上游原文", async () => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 500, body: "内部错误：数据库连不上" }));
      const response = await adapter.invoke(makeRequest(), ctx());
      expect(response.envelope.message).toBe("dependency unavailable");
      expect(String(response.envelope.details?.["raw_excerpt"])).toContain("内部错误");
    });
  });

  describe("TC-ADAPTER-REF-4 legacy-rest 流式与健康探测（§5.1）", () => {
    it("NDJSON 逐行转 delta", async () => {
      const { adapter, ctx } = makeLegacy(() => ({
        status: 200,
        body: "",
        stream: '{"content":"a"}\n{"content":"b"}\n',
      }));
      const events = [];
      for await (const event of adapter.invokeStream(makeRequest(), ctx())) {
        events.push(event);
      }
      expect(events.map((event) => event.event)).toEqual(["delta", "delta", "end"]);
      expect(events[0]?.data.content).toBe("a");
    });

    it("NDJSON 行不是合法 JSON → error(30005)", async () => {
      const { adapter, ctx } = makeLegacy(() => ({
        status: 200,
        body: "",
        stream: "not-json\n",
      }));
      const events = [];
      for await (const event of adapter.invokeStream(makeRequest(), ctx())) {
        events.push(event);
      }
      expect(events[events.length - 1]?.event).toBe("error");
      expect(events[events.length - 1]?.data.code).toBe(ERROR_CODES.AGENT_BAD_RESPONSE);
    });

    it("流式请求没有对应路由 → error(30004)", async () => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 200, body: "" }));
      const events = [];
      for await (const event of adapter.invokeStream(makeRequest({ capability: "nope" }), ctx())) {
        events.push(event);
      }
      expect(events[0]?.event).toBe("error");
      expect(events[0]?.data.code).toBe(ERROR_CODES.ADAPTER_ERROR);
    });

    it("健康探测：2xx 即健康", async () => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 204, body: "" }));
      const report = await adapter.healthProbe(ctx());
      expect(report.healthy).toBe(true);
      expect(report.upstream_status).toBe(204);
    });

    it("健康探测：非 2xx 即不健康", async () => {
      const { adapter, ctx } = makeLegacy(() => ({ status: 503, body: "" }));
      const report = await adapter.healthProbe(ctx());
      expect(report.healthy).toBe(false);
      expect(String(report.reason)).toContain("503");
    });
  });

  describe("TC-ADAPTER-REF-5 openai-compat 调用与映射（§5.2）", () => {
    it("成功时 data 是定形对象", async () => {
      const { adapter, ctx } = makeOpenAi(() => ({
        status: 200,
        body: JSON.stringify({
          choices: [{ message: { content: "hello" }, finish_reason: "stop" }],
          usage: { total_tokens: 12 },
        }),
      }));
      const response = await adapter.invoke(
        makeRequest({ input: { text: "hi" } }),
        ctx({ adapter_config: { model: "gpt-x" } }),
      );
      expect(response.envelope.code).toBe(ERROR_CODES.OK);
      expect(response.envelope.data).toEqual({
        content: "hello",
        finish_reason: "stop",
        usage: { total_tokens: 12 },
      });
    });

    it("input.text 映射成一条 user 消息", async () => {
      const { adapter, http, ctx } = makeOpenAi(() => ({ status: 200, body: "{}" }));
      await adapter.invoke(
        makeRequest({ input: { text: "hi" } }),
        ctx({ adapter_config: { model: "gpt-x" } }),
      );
      const body = JSON.parse(http.calls[0]?.body ?? "{}");
      expect(body.model).toBe("gpt-x");
      expect(body.messages).toEqual([{ role: "user", content: "hi" }]);
      expect(body.stream).toBe(false);
    });

    it("input.messages 数组逐条映射，缺角色用默认角色", async () => {
      const { adapter, http, ctx } = makeOpenAi(() => ({ status: 200, body: "{}" }));
      await adapter.invoke(
        makeRequest({
          input: { messages: [{ role: "system", content: "s" }, { content: "u" }] },
        }),
        ctx({ adapter_config: { model: "gpt-x" } }),
      );
      const body = JSON.parse(http.calls[0]?.body ?? "{}");
      expect(body.messages).toEqual([
        { role: "system", content: "s" },
        { role: "user", content: "u" },
      ]);
    });

    it("messages_map 指定角色与内容字段（输入侧与上游侧同名）", async () => {
      const { adapter, http, ctx } = makeOpenAi(() => ({ status: 200, body: "{}" }));
      await adapter.invoke(
        makeRequest({ input: { messages: [{ r: "user", c: "c" }] } }),
        ctx({
          adapter_config: {
            model: "m",
            messages_map: { role_field: "r", content_field: "c" },
          },
        }),
      );
      const body = JSON.parse(http.calls[0]?.body ?? "{}");
      expect(body.messages).toEqual([{ r: "user", c: "c" }]);
    });

    it("input 既没有 messages 也没有 text → 30004", async () => {
      const { adapter, ctx } = makeOpenAi(() => ({ status: 200, body: "{}" }));
      const response = await adapter.invoke(
        makeRequest({ input: {} }),
        ctx({ adapter_config: { model: "gpt-x" } }),
      );
      expect(response.envelope.code).toBe(ERROR_CODES.ADAPTER_ERROR);
    });

    it("能力没有配置模型名 → 30004", async () => {
      const { adapter, ctx } = makeOpenAi(() => ({ status: 200, body: "{}" }), {});
      const response = await adapter.invoke(makeRequest(), ctx());
      expect(response.envelope.code).toBe(ERROR_CODES.ADAPTER_ERROR);
    });

    it("models 优先于固定 model", async () => {
      const { adapter, http, ctx } = makeOpenAi(() => ({ status: 200, body: "{}" }));
      await adapter.invoke(
        makeRequest(),
        ctx({
          adapter_config: {
            model: "fallback",
            models: { review_contract: "specialized" },
          },
        }),
      );
      expect(JSON.parse(http.calls[0]?.body ?? "{}").model).toBe("specialized");
    });
  });

  describe("TC-ADAPTER-REF-6 openai-compat 错误翻译（§5.2）", () => {
    it("error.type=authentication_error → 20003", async () => {
      const { adapter, ctx } = makeOpenAi(() => ({
        status: 401,
        body: JSON.stringify({ error: { type: "authentication_error", message: "bad key" } }),
      }));
      const response = await adapter.invoke(makeRequest(), ctx({ adapter_config: { model: "m" } }));
      expect(response.envelope.code).toBe(ERROR_CODES.CREDENTIAL_INVALID);
    });

    it("error.type=invalid_request_error → 10001", async () => {
      const { adapter, ctx } = makeOpenAi(() => ({
        status: 400,
        body: JSON.stringify({ error: { type: "invalid_request_error" } }),
      }));
      const response = await adapter.invoke(makeRequest(), ctx({ adapter_config: { model: "m" } }));
      expect(response.envelope.code).toBe(ERROR_CODES.INVALID_PARAM);
    });

    it("上游返回非 JSON → 30005", async () => {
      const { adapter, ctx } = makeOpenAi(() => ({ status: 200, body: "not json" }));
      const response = await adapter.invoke(makeRequest(), ctx({ adapter_config: { model: "m" } }));
      expect(response.envelope.code).toBe(ERROR_CODES.AGENT_BAD_RESPONSE);
    });

    it("健康探测非 2xx → 不健康", async () => {
      const { adapter, ctx } = makeOpenAi(() => ({ status: 500, body: "" }));
      const report = await adapter.healthProbe(ctx());
      expect(report.healthy).toBe(false);
    });
  });

  describe("TC-ADAPTER-REF-7 openai-compat SSE 流式（§5.2）", () => {
    it("data: 块转 delta，[DONE] 收尾并补 end", async () => {
      const { adapter, ctx } = makeOpenAi(() => ({
        status: 200,
        body: "",
        stream: [
          'data: {"choices":[{"delta":{"content":"he"}}]}',
          "",
          'data: {"choices":[{"delta":{"content":"llo"},"finish_reason":"stop"}],"usage":{"total_tokens":3}}',
          "",
          "data: [DONE]",
          "",
        ].join("\n"),
      }));
      const events = [];
      for await (const event of adapter.invokeStream(
        makeRequest(),
        ctx({ adapter_config: { model: "m" } }),
      )) {
        events.push(event);
      }
      expect(events.map((event) => event.event)).toEqual(["delta", "delta", "end"]);
      expect(events[0]?.data.content).toBe("he");
      expect(events[2]?.data.finish_reason).toBe("stop");
      expect(events[2]?.data.usage).toEqual({ total_tokens: 3 });
    });

    it("流内 error 块 → error 事件", async () => {
      const { adapter, ctx } = makeOpenAi(() => ({
        status: 200,
        body: "",
        stream: 'data: {"error":{"type":"invalid_request_error","message":"bad"}}\n\n',
      }));
      const events = [];
      for await (const event of adapter.invokeStream(
        makeRequest(),
        ctx({ adapter_config: { model: "m" } }),
      )) {
        events.push(event);
      }
      expect(events[events.length - 1]?.event).toBe("error");
      expect(events[events.length - 1]?.data.code).toBe(ERROR_CODES.INVALID_PARAM);
    });

    it("经流服务后 seq 从 1 重新编号", async () => {
      const registry = createAdapterRegistry();
      const http = new FakeOutboundHttpClient(() => ({
        status: 200,
        body: "",
        stream: [
          'data: {"choices":[{"delta":{"content":"a"}}]}',
          "",
          'data: {"choices":[{"delta":{"content":"b"}}]}',
          "",
          "data: [DONE]",
          "",
        ].join("\n"),
      }));
      const adapter = new OpenAiCompatAdapter("openai-compat", http);
      registry.register(OPENAI_COMPAT_PROFILE, adapter);
      const service = new AdapterStreamService(registry);
      const outcome = await service.openStream({
        profile_id: "openai-compat",
        request: makeRequest(),
        context: makeContext({ adapter_config: { model: "m" } }),
      });
      const events = [];
      for await (const event of outcome.events) {
        events.push(event);
      }
      expect(events.map((event) => event.event)).toEqual(["start", "delta", "delta", "end"]);
      expect(events[1]?.data.seq).toBe(1);
      expect(events[2]?.data.seq).toBe(2);
    });
  });
});

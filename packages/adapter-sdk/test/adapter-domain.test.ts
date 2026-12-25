/**
 * 适配运行时**领域层**测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/adapter-contract.md` §2（类型与包络形状）
 *   - §3.1（Profile 标识规则）
 *   - §3.3（能力维度闸门）
 *   - §4（凭证注入）
 *   - §6.2 / §6.3（错误翻译表与六条细则）
 *   - §7.2（超时语义）
 *   - `docs/contracts/stream-async.md` §2 / §3 / §4（序列不变量与 `seq` 规则）
 *
 * 用例编号：TC-ADAPTER-DOM-1 ~ TC-ADAPTER-DOM-8。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import {
  ADAPTER_ID_MAX_LENGTH,
  ADAPTER_ID_MIN_LENGTH,
  ADAPTER_ID_PATTERN,
  adapterFailureEnvelope,
  adapterSuccessEnvelope,
  assertValidAdapterId,
  effectiveAdapterTimeoutMs,
  evaluateCapabilityGate,
  injectCredential,
  isCredentialUsable,
  isTimeoutClamped,
  isValidAdapterId,
  normalizeAdapterStream,
  translateUpstreamFailure,
  type AdapterProfile,
  type AdapterStreamEvent,
} from "../src/domain";

const TRACE_ID = "tr_01HZY3K9MNPQRSTVWXYZ01234AB";
const REQUEST_ID = "req_01HZY3K9MNPQRSTVWXYZ01234AB";

/** 造一个能力齐备的 Profile。 */
function makeProfile(overrides: Partial<AdapterProfile> = {}): AdapterProfile {
  return {
    id: "demo-profile",
    version: "1.0.0",
    display_name: "演示 Profile",
    capabilities: {
      invoke: true,
      stream: true,
      async_task: true,
      cancel: true,
      health: true,
    },
    ...overrides,
  };
}

describe("适配运行时领域层", () => {
  describe("TC-ADAPTER-DOM-1 Profile 标识规则（§3.1）", () => {
    it("合法标识：字母开头，2~64 位", () => {
      expect(isValidAdapterId("ab")).toBe(true);
      expect(isValidAdapterId("legacy-rest")).toBe(true);
      expect(isValidAdapterId("openai_compat")).toBe(true);
      expect(isValidAdapterId("a".repeat(ADAPTER_ID_MAX_LENGTH))).toBe(true);
    });

    it("非法标识：数字开头、下划线开头、过短、含大写、含点", () => {
      expect(isValidAdapterId("1abc")).toBe(false);
      expect(isValidAdapterId("_abc")).toBe(false);
      expect(isValidAdapterId("a")).toBe(false);
      expect(isValidAdapterId("Legacy")).toBe(false);
      expect(isValidAdapterId("legacy.rest")).toBe(false);
      expect(isValidAdapterId("a".repeat(ADAPTER_ID_MAX_LENGTH + 1))).toBe(false);
    });

    it("标识长度下界是 2", () => {
      expect(ADAPTER_ID_MIN_LENGTH).toBe(2);
      expect(ADAPTER_ID_PATTERN.test("a")).toBe(false);
    });

    it("assertValidAdapterId 对非法标识抛错", () => {
      expect(() => assertValidAdapterId("ok-id")).not.toThrow();
      expect(() => assertValidAdapterId("BAD")).toThrow(/非法 adapter profile 标识/);
    });
  });

  describe("TC-ADAPTER-DOM-2 包络构造（§2 / §6.3 规则 4、5）", () => {
    it("成功包络：code=0、data 有值、不带 details", () => {
      const envelope = adapterSuccessEnvelope(
        { ok: true },
        { trace_id: TRACE_ID, request_id: REQUEST_ID },
      );
      expect(envelope.code).toBe(ERROR_CODES.OK);
      expect(envelope.message).toBe("success");
      expect(envelope.data).toEqual({ ok: true });
      expect(envelope.trace_id).toBe(TRACE_ID);
      expect(envelope.request_id).toBe(REQUEST_ID);
      expect(envelope.details).toBeUndefined();
    });

    it("失败包络：data 恒为 null、message 取码表 name_en", () => {
      const envelope = adapterFailureEnvelope(
        ERROR_CODES.CREDENTIAL_INVALID,
        { trace_id: TRACE_ID, request_id: REQUEST_ID },
        { direction: "outbound" },
      );
      expect(envelope.code).toBe(ERROR_CODES.CREDENTIAL_INVALID);
      expect(envelope.message).toBe("credential invalid");
      expect(envelope.data).toBeNull();
      expect(envelope.details).toEqual({ direction: "outbound" });
    });

    it("失败包络不允许用成功码 0", () => {
      expect(() =>
        adapterFailureEnvelope(0, { trace_id: TRACE_ID, request_id: REQUEST_ID }),
      ).toThrow(/失败包络的 code 不能是 0/);
    });
  });

  describe("TC-ADAPTER-DOM-3 凭证注入（§4）", () => {
    it("api_key 落到声明的请求头，缺省用 Authorization", () => {
      expect(injectCredential({}, { type: "api_key", value: "k" })).toEqual({
        Authorization: "k",
      });
      expect(injectCredential({}, { type: "api_key", header: "X-Api-Key", value: "k" })).toEqual({
        "X-Api-Key": "k",
      });
    });

    it("oauth2 加 Bearer 前缀", () => {
      expect(injectCredential({}, { type: "oauth2", value: "t" })).toEqual({
        Authorization: "Bearer t",
      });
    });

    it("mtls 不落请求头（证书由传输层使用）", () => {
      expect(
        injectCredential({ Accept: "application/json" }, { type: "mtls", value: "cert" }),
      ).toEqual({
        Accept: "application/json",
      });
    });

    it("none 与未声明凭证都不改请求头", () => {
      expect(injectCredential({ A: "1" }, { type: "none" })).toEqual({ A: "1" });
      expect(injectCredential({ A: "1" }, undefined)).toEqual({ A: "1" });
    });

    it("声明了类型却没有值时不伪造空头", () => {
      expect(injectCredential({}, { type: "api_key" })).toEqual({});
      expect(injectCredential({}, { type: "api_key", value: "" })).toEqual({});
    });

    it("不改入参（返回新对象）", () => {
      const headers = { A: "1" };
      const result = injectCredential(headers, { type: "api_key", value: "k" });
      expect(headers).toEqual({ A: "1" });
      expect(result).not.toBe(headers);
    });

    it("isCredentialUsable 判定各类凭证是否可用", () => {
      expect(isCredentialUsable(undefined)).toBe(false);
      expect(isCredentialUsable({ type: "none" })).toBe(true);
      expect(isCredentialUsable({ type: "api_key", value: "k" })).toBe(true);
      expect(isCredentialUsable({ type: "api_key" })).toBe(false);
      expect(isCredentialUsable({ type: "mtls", ca_ref: "ca" })).toBe(true);
      expect(isCredentialUsable({ type: "mtls" })).toBe(false);
    });
  });

  describe("TC-ADAPTER-DOM-4 超时语义（§7.2）", () => {
    it("三者取 min", () => {
      expect(
        effectiveAdapterTimeoutMs({
          manifest_timeout_ms: 30_000,
          options_timeout_ms: 5_000,
          deployment_timeout_ms: 10_000,
        }),
      ).toBe(5_000);
    });

    it("options 缺省不参与比较", () => {
      expect(
        effectiveAdapterTimeoutMs({
          manifest_timeout_ms: 30_000,
          deployment_timeout_ms: 10_000,
        }),
      ).toBe(10_000);
    });

    it("非法值（0 / 负数 / 非有限）不参与比较", () => {
      expect(
        effectiveAdapterTimeoutMs({
          manifest_timeout_ms: 30_000,
          options_timeout_ms: 0,
          deployment_timeout_ms: Number.NaN,
        }),
      ).toBe(30_000);
    });

    it("上下界夹逼：下界 100、上界 600000", () => {
      expect(effectiveAdapterTimeoutMs({ manifest_timeout_ms: 1 })).toBe(100);
      expect(effectiveAdapterTimeoutMs({ manifest_timeout_ms: 9_999_999 })).toBe(600_000);
    });

    it("全部缺省落上界", () => {
      expect(effectiveAdapterTimeoutMs({ manifest_timeout_ms: 0 })).toBe(600_000);
    });

    it("isTimeoutClamped 判定是否顶到上界", () => {
      expect(isTimeoutClamped(600_000)).toBe(true);
      expect(isTimeoutClamped(1_000)).toBe(false);
    });
  });

  describe("TC-ADAPTER-DOM-5 能力闸门（§3.3）", () => {
    it("Profile 不提供 invoke → 30003", () => {
      const profile = makeProfile({
        capabilities: { invoke: false, stream: true, async_task: true, cancel: true, health: true },
      });
      const result = evaluateCapabilityGate({
        profile,
        capability: "c1",
        stream: false,
        async: false,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ERROR_CODES.CAPABILITY_UNSUPPORTED);
        expect(result.details["capability"]).toBe("c1");
      }
    });

    it("请求流式但 Profile 不支持 → 30007", () => {
      const profile = makeProfile({
        capabilities: { invoke: true, stream: false, async_task: true, cancel: true, health: true },
      });
      const result = evaluateCapabilityGate({
        profile,
        capability: "c1",
        stream: true,
        async: false,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ERROR_CODES.STREAM_UNSUPPORTED);
      }
    });

    it("请求异步但 Profile 不支持 → 30008", () => {
      const profile = makeProfile({
        capabilities: { invoke: true, stream: true, async_task: false, cancel: true, health: true },
      });
      const result = evaluateCapabilityGate({
        profile,
        capability: "c1",
        stream: false,
        async: true,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ERROR_CODES.ASYNC_UNSUPPORTED);
      }
    });

    it("全部支持 → 放行", () => {
      const result = evaluateCapabilityGate({
        profile: makeProfile(),
        capability: "c1",
        stream: true,
        async: true,
      });
      expect(result.ok).toBe(true);
    });
  });

  describe("TC-ADAPTER-DOM-6 错误翻译（§6.2 / §6.3）", () => {
    it("规则 1：上游返回平台码时原样透传", () => {
      const result = translateUpstreamFailure({
        status: 200,
        body: { code: ERROR_CODES.CREDENTIAL_INVALID },
        adapter_type: "demo",
      });
      expect(result.code).toBe(ERROR_CODES.CREDENTIAL_INVALID);
    });

    it("规则 2：私有码命中 error_map 时翻译", () => {
      const result = translateUpstreamFailure({
        status: 200,
        body: { code: "E1001" },
        error_map: { E1001: ERROR_CODES.RATE_LIMITED },
        adapter_type: "demo",
      });
      expect(result.code).toBe(ERROR_CODES.RATE_LIMITED);
      expect(result.details["upstream_code"]).toBe("E1001");
    });

    it("规则 2：私有码未声明映射 → 30004", () => {
      const result = translateUpstreamFailure({
        status: 200,
        body: { code: "E9999" },
        adapter_type: "demo",
      });
      expect(result.code).toBe(ERROR_CODES.ADAPTER_ERROR);
      expect(String(result.details["reason"])).toMatch(/error_map/);
    });

    it("规则 3：结构化错误体优先于 HTTP 状态", () => {
      const result = translateUpstreamFailure({
        status: 500,
        body: { code: ERROR_CODES.RATE_LIMITED },
        adapter_type: "demo",
      });
      expect(result.code).toBe(ERROR_CODES.RATE_LIMITED);
    });

    it("HTTP 状态分段：401/403 → 20003，429 → 10006，5xx → 50002", () => {
      expect(translateUpstreamFailure({ status: 401, adapter_type: "demo" }).code).toBe(
        ERROR_CODES.CREDENTIAL_INVALID,
      );
      expect(translateUpstreamFailure({ status: 403, adapter_type: "demo" }).code).toBe(
        ERROR_CODES.CREDENTIAL_INVALID,
      );
      expect(translateUpstreamFailure({ status: 429, adapter_type: "demo" }).code).toBe(
        ERROR_CODES.RATE_LIMITED,
      );
      expect(translateUpstreamFailure({ status: 503, adapter_type: "demo" }).code).toBe(
        ERROR_CODES.DEPENDENCY_UNAVAILABLE,
      );
      expect(translateUpstreamFailure({ status: 404, adapter_type: "demo" }).code).toBe(
        ERROR_CODES.NOT_FOUND,
      );
      expect(translateUpstreamFailure({ status: 400, adapter_type: "demo" }).code).toBe(
        ERROR_CODES.INVALID_PARAM,
      );
      expect(translateUpstreamFailure({ status: 415, adapter_type: "demo" }).code).toBe(
        ERROR_CODES.UNSUPPORTED_CONTENT_TYPE,
      );
      expect(translateUpstreamFailure({ status: 200, adapter_type: "demo" }).code).toBe(
        ERROR_CODES.ADAPTER_ERROR,
      );
    });

    it("OpenAI 兼容形态的 error.type 按 §5.2 翻译", () => {
      expect(
        translateUpstreamFailure({
          status: 400,
          body: { error: { type: "invalid_request_error" } },
          adapter_type: "demo",
        }).code,
      ).toBe(ERROR_CODES.INVALID_PARAM);
      expect(
        translateUpstreamFailure({
          status: 401,
          body: { error: { type: "authentication_error" } },
          adapter_type: "demo",
        }).code,
      ).toBe(ERROR_CODES.CREDENTIAL_INVALID);
      expect(
        translateUpstreamFailure({
          status: 429,
          body: { error: { type: "rate_limit_error" } },
          adapter_type: "demo",
        }).code,
      ).toBe(ERROR_CODES.RATE_LIMITED);
      expect(
        translateUpstreamFailure({
          status: 404,
          body: { error: { type: "not_found_error" } },
          adapter_type: "demo",
        }).code,
      ).toBe(ERROR_CODES.NOT_FOUND);
    });

    it("OpenAI 兼容形态的 error.code 走 error_map，未声明则 30004", () => {
      const mapped = translateUpstreamFailure({
        status: 400,
        body: { error: { code: "bad_thing" } },
        error_map: { bad_thing: ERROR_CODES.INVALID_PARAM },
        adapter_type: "demo",
      });
      expect(mapped.code).toBe(ERROR_CODES.INVALID_PARAM);
      const unmapped = translateUpstreamFailure({
        status: 400,
        body: { error: { code: "bad_thing" } },
        adapter_type: "demo",
      });
      expect(unmapped.code).toBe(ERROR_CODES.ADAPTER_ERROR);
    });

    it("details 记 adapter_type / upstream_status / raw_excerpt", () => {
      const result = translateUpstreamFailure({
        status: 502,
        raw: "boom",
        adapter_type: "demo",
        timeout_ms: 1_000,
        elapsed_ms: 12,
      });
      expect(result.details["adapter_type"]).toBe("demo");
      expect(result.details["upstream_status"]).toBe(502);
      expect(result.details["raw_excerpt"]).toBe("boom");
      expect(result.details["timeout_ms"]).toBe(1_000);
      expect(result.details["elapsed_ms"]).toBe(12);
    });

    it("raw_excerpt 截断到 200 字符", () => {
      const result = translateUpstreamFailure({
        status: 500,
        raw: "x".repeat(500),
        adapter_type: "demo",
      });
      expect(String(result.details["raw_excerpt"])).toHaveLength(200);
    });
  });

  describe("TC-ADAPTER-DOM-7 流式序列重排（stream-async §2 / §4）", () => {
    const ctx = { trace_id: TRACE_ID, span_id: "sp_01HZY3K9MNPQRSTVWXYZ01234AB", capability: "c1" };

    /** 造一条原始事件。 */
    function raw(
      event: AdapterStreamEvent["event"],
      data: Partial<AdapterStreamEvent["data"]> = {},
    ): AdapterStreamEvent {
      return { event, data: { trace_id: TRACE_ID, span_id: "sp_1", ...data } };
    }

    /** 收集归一化后的事件。 */
    async function collect(
      source: AsyncIterable<AdapterStreamEvent>,
    ): Promise<AdapterStreamEvent[]> {
      const events: AdapterStreamEvent[] = [];
      for await (const event of source) {
        events.push(event);
      }
      return events;
    }

    it("第一个事件恒为 start，且带 capability", async () => {
      const events = await collect(
        normalizeAdapterStream(
          (async function* () {
            yield raw("delta", { content: "a" });
            yield raw("end");
          })(),
          ctx,
        ),
      );
      expect(events[0]?.event).toBe("start");
      expect(events[0]?.data.capability).toBe("c1");
    });

    it("I-S3：上游的第二个 start 被丢弃", async () => {
      const events = await collect(
        normalizeAdapterStream(
          (async function* () {
            yield raw("start");
            yield raw("delta", { content: "a" });
            yield raw("end");
          })(),
          ctx,
        ),
      );
      expect(events.filter((event) => event.event === "start")).toHaveLength(1);
    });

    it("seq 从 1 重新编号，不透传上游序号", async () => {
      const events = await collect(
        normalizeAdapterStream(
          (async function* () {
            yield raw("delta", { content: "a", seq: 17 });
            yield raw("delta", { content: "b", seq: 99 });
            yield raw("end");
          })(),
          ctx,
        ),
      );
      const deltas = events.filter((event) => event.event === "delta");
      expect(deltas.map((event) => event.data.seq)).toEqual([1, 2]);
    });

    it("ping 不带 seq", async () => {
      const events = await collect(
        normalizeAdapterStream(
          (async function* () {
            yield raw("ping");
            yield raw("end");
          })(),
          ctx,
        ),
      );
      const ping = events.find((event) => event.event === "ping");
      expect(ping?.data.seq).toBeUndefined();
    });

    it("I-S2：上游提前断开 → 30015", async () => {
      const events = await collect(
        normalizeAdapterStream(
          (async function* () {
            yield raw("delta", { content: "a" });
          })(),
          ctx,
        ),
      );
      const last = events[events.length - 1];
      expect(last?.event).toBe("error");
      expect(last?.data.code).toBe(ERROR_CODES.STREAM_PROTOCOL_VIOLATION);
    });

    it("上游抛异常 → 30004 错误事件", async () => {
      const events = await collect(
        normalizeAdapterStream(
          (async function* () {
            yield raw("delta", { content: "a" });
            throw new Error("upstream died");
          })(),
          ctx,
        ),
      );
      const last = events[events.length - 1];
      expect(last?.event).toBe("error");
      expect(last?.data.code).toBe(ERROR_CODES.ADAPTER_ERROR);
    });

    it("end 之后的事件被丢弃（不再补第二个终态）", async () => {
      const events = await collect(
        normalizeAdapterStream(
          (async function* () {
            yield raw("delta", { content: "a" });
            yield raw("end");
            yield raw("delta", { content: "b" });
          })(),
          ctx,
        ),
      );
      expect(events.filter((event) => event.event === "end")).toHaveLength(1);
      expect(events.filter((event) => event.event === "delta")).toHaveLength(1);
    });
  });

  describe("TC-ADAPTER-DOM-8 家族能力上界（§5）", () => {
    it("openai-compat 不支持异步，其余按契约 §5 逐类声明", () => {
      expect(
        evaluateCapabilityGate({
          profile: makeProfile({
            capabilities: {
              invoke: true,
              stream: true,
              async_task: false,
              cancel: false,
              health: true,
            },
          }),
          capability: "c1",
          stream: false,
          async: true,
        }).ok,
      ).toBe(false);
    });
  });
});

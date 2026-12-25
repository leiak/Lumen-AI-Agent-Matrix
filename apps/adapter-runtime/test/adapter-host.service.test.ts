import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import {
  AdapterExecutionService,
  AdapterStreamService,
  createAdapterRegistry,
  type Adapter,
  type AdapterContext,
  type AdapterProfile,
  type AdapterRequest,
  type AdapterResponse,
  type AdapterStreamEvent,
} from "@agentvisor/adapter-sdk";

import { AdapterHostService } from "../src/application/adapter-host.service";

/**
 * 宿主用例层的测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/adapter-runtime.md` §6（错误口径）、§6.1（流没能建立 vs 流内失败）、
 *     §8（健康与就绪）；
 *   - `docs/adr/0019-adapter-host-process-and-internal-rpc.md` §四（能力开关与失败口径）。
 *
 * 用例编号：TC-ADAPTER-HOST-1 ~ TC-ADAPTER-HOST-16。
 */

/** 假 Profile。 */
const PROFILE: AdapterProfile = {
  id: "legacy-rest",
  version: "1.0.0",
  display_name: "HTTP REST 存量接口",
  capabilities: {
    invoke: true,
    stream: true,
    async_task: false,
    cancel: false,
    health: true,
  },
};

/** 假 Adapter：按脚本作答。 */
class ScriptedAdapter implements Adapter {
  constructor(
    private readonly invokeHandler: (
      req: AdapterRequest,
      ctx: AdapterContext,
    ) => Promise<AdapterResponse> | AdapterResponse,
    private readonly streamHandler: (
      req: AdapterRequest,
      ctx: AdapterContext,
    ) => AsyncIterable<AdapterStreamEvent> = () => emptyStream(),
  ) {}

  async invoke(req: AdapterRequest, ctx: AdapterContext): Promise<AdapterResponse> {
    return this.invokeHandler(req, ctx);
  }

  invokeStream(req: AdapterRequest, ctx: AdapterContext): AsyncIterable<AdapterStreamEvent> {
    return this.streamHandler(req, ctx);
  }

  async cancelTask(): Promise<void> {
    // 无取消语义。
  }

  async healthProbe(): Promise<{ readonly healthy: boolean }> {
    return { healthy: true };
  }
}

/** 一条空事件流。 */
function emptyStream(): AsyncIterable<AdapterStreamEvent> {
  return {
    async *[Symbol.asyncIterator](): AsyncIterator<AdapterStreamEvent> {
      // 什么都不吐。
    },
  };
}

/** 一份合法请求体。 */
function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    adapter: "legacy-rest",
    capability: "review_contract",
    input: { document_id: "doc_1" },
    options: { stream: false, async: false, timeout_ms: 30_000 },
    runtime: {
      protocol: "https",
      base_url: "https://upstream.example.com",
      invoke_path: "/invoke",
      health_path: "/healthz",
      streaming: false,
      async_task: false,
      timeout_ms: 30_000,
    },
    trace: {
      trace_id: "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
      request_id: "req_01HZY3K9MNPQRSTVWXYZ01234AB",
    },
    scope: {
      tenant_id: "tnt_01HZY3K9MNPQRSTVWXYZ01234AB",
      project_id: "prj_01HZY3K9MNPQRSTVWXYZ01234AB",
      environment: "dev",
      agent_name: "demo-agent",
      agent_version: "1.0.0",
    },
    ...overrides,
  };
}

/** 造一个宿主服务（注册表里装上给定的 Profile 与 Adapter）。 */
function hostOf(options: {
  readonly enabled?: boolean;
  readonly loadErrors?: readonly string[];
  readonly adapter?: Adapter;
  readonly register?: boolean;
}): AdapterHostService {
  const registry = createAdapterRegistry();
  if (options.register !== false) {
    registry.register(PROFILE, options.adapter ?? new ScriptedAdapter(() => successResponse()));
  }
  return new AdapterHostService(
    registry,
    new AdapterExecutionService(registry),
    new AdapterStreamService(registry),
    {
      enabled: options.enabled ?? true,
      loadErrors: options.loadErrors ?? [],
    },
  );
}

/** 构造一个成功包络。 */
function successResponse(data: unknown = { summary: "审阅通过" }): AdapterResponse {
  return {
    envelope: {
      code: ERROR_CODES.OK,
      message: "success",
      data,
      trace_id: "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
      request_id: "req_01HZY3K9MNPQRSTVWXYZ01234AB",
      timestamp: "2026-12-25T08:00:00.000Z",
    },
    elapsed_ms: 12,
  };
}

/** 构造一个失败包络。 */
function failureResponse(code: number): AdapterResponse {
  return {
    envelope: {
      code,
      message: "adapter error",
      data: null,
      trace_id: "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
      request_id: "req_01HZY3K9MNPQRSTVWXYZ01234AB",
      timestamp: "2026-12-25T08:00:00.000Z",
      details: { adapter_type: "legacy-rest", reason: "upstream returned 502" },
    },
    elapsed_ms: 12,
  };
}

/** 断言一次调用抛出指定错误码。 */
async function expectCode(promise: Promise<unknown>, code: number): Promise<PlatformError> {
  let thrown: unknown;
  try {
    await promise;
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(PlatformError);
  const error = thrown as PlatformError;
  expect(error.code).toBe(code);
  return error;
}

describe("宿主就绪判定", () => {
  it("TC-ADAPTER-HOST-1：能力开关开启且装配无错 → 就绪", () => {
    expect(hostOf({}).readiness()).toEqual({ ready: true, reason: undefined });
  });

  it("TC-ADAPTER-HOST-2：能力开关关闭 → 不就绪，但原因**不是**故障", () => {
    const readiness = hostOf({ enabled: false }).readiness();
    expect(readiness.ready).toBe(false);
    expect(readiness.reason).toBe("adapter_feature_disabled");
  });

  it("TC-ADAPTER-HOST-3：参考 Profile 装载失败 → 不就绪", () => {
    const readiness = hostOf({ loadErrors: ["legacy-rest@1.0.0: boom"] }).readiness();
    expect(readiness.ready).toBe(false);
    expect(readiness.reason).toBe("profiles_not_loaded");
  });
});

describe("宿主同步调用", () => {
  it("TC-ADAPTER-HOST-4：成功 → 返回成功包络", async () => {
    const envelope = await hostOf({}).invoke(validBody());
    expect(envelope.code).toBe(ERROR_CODES.OK);
    expect(envelope.data).toEqual({ summary: "审阅通过" });
  });

  it("TC-ADAPTER-HOST-5：能力开关关闭 → 一律 20015", async () => {
    await expectCode(
      hostOf({ enabled: false }).invoke(validBody()),
      ERROR_CODES.CONTRACT_MODE_UNSUPPORTED,
    );
  });

  it("TC-ADAPTER-HOST-6：Profile 未注册 → 20015", async () => {
    await expectCode(
      hostOf({ register: false }).invoke(validBody()),
      ERROR_CODES.CONTRACT_MODE_UNSUPPORTED,
    );
  });

  it("TC-ADAPTER-HOST-7：请求体非法 → 10001", async () => {
    await expectCode(hostOf({}).invoke({}), ERROR_CODES.INVALID_PARAM);
  });

  it("TC-ADAPTER-HOST-8：上游失败 → 抛 PlatformError，**码原样透传**", async () => {
    const host = hostOf({
      adapter: new ScriptedAdapter(() => failureResponse(ERROR_CODES.ADAPTER_ERROR)),
    });
    const error = await expectCode(host.invoke(validBody()), ERROR_CODES.ADAPTER_ERROR);
    expect(error.details?.["reason"]).toBe("upstream returned 502");
  });

  it("TC-ADAPTER-HOST-9：上游被取消 → 50002（取消不是错误，但同步端点必须给结论）", async () => {
    const controller = new AbortController();
    controller.abort();
    const host = hostOf({
      adapter: new ScriptedAdapter(() => {
        throw new Error("aborted");
      }),
    });
    const error = await expectCode(
      host.invoke(validBody(), controller.signal),
      ERROR_CODES.DEPENDENCY_UNAVAILABLE,
    );
    expect(error.details?.["reason"]).toBe("canceled");
  });

  it("TC-ADAPTER-HOST-10：能力闸门不通过（Profile 不支持异步）→ 30008", async () => {
    const host = hostOf({});
    const error = await expectCode(
      host.invoke(validBody({ options: { stream: false, async: true, timeout_ms: 30_000 } })),
      ERROR_CODES.ASYNC_UNSUPPORTED,
    );
    expect(error.details?.["capability"]).toBe("review_contract");
  });
});

describe("宿主流式调用", () => {
  it("TC-ADAPTER-HOST-11：options.stream 不为 true → 10001（流没能建立）", async () => {
    await expectCode(
      hostOf({}).openStream(validBody(), new AbortController().signal),
      ERROR_CODES.INVALID_PARAM,
    );
  });

  it("TC-ADAPTER-HOST-12：Profile 未注册 → 20015（流没能建立）", async () => {
    const body = validBody({ options: { stream: true, async: false, timeout_ms: 30_000 } });
    await expectCode(
      hostOf({ register: false }).openStream(body, new AbortController().signal),
      ERROR_CODES.CONTRACT_MODE_UNSUPPORTED,
    );
  });

  it("TC-ADAPTER-HOST-13：能力开关关闭 → 20015", async () => {
    const body = validBody({ options: { stream: true, async: false, timeout_ms: 30_000 } });
    await expectCode(
      hostOf({ enabled: false }).openStream(body, new AbortController().signal),
      ERROR_CODES.CONTRACT_MODE_UNSUPPORTED,
    );
  });

  it("TC-ADAPTER-HOST-14：正常开流 → 事件序列以 start 开头", async () => {
    const host = hostOf({
      adapter: new ScriptedAdapter(
        () => successResponse(),
        () => ({
          async *[Symbol.asyncIterator](): AsyncIterator<AdapterStreamEvent> {
            yield {
              event: "delta",
              data: {
                trace_id: "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
                span_id: "",
                content: "审阅结果",
              },
            };
            yield {
              event: "end",
              data: { trace_id: "tr_01HZY3K9MNPQRSTVWXYZ01234AB", span_id: "" },
            };
          },
        }),
      ),
    });
    const body = validBody({ options: { stream: true, async: false, timeout_ms: 30_000 } });
    const events = await host.openStream(body, new AbortController().signal);
    const collected: AdapterStreamEvent[] = [];
    for await (const event of events) {
      collected.push(event);
    }
    expect(collected.map((event) => event.event)).toEqual(["start", "delta", "end"]);
    expect(collected[1]?.data.seq).toBe(1);
  });

  it("TC-ADAPTER-HOST-15：流内失败 → 流以 error 事件收尾，**不是**抛错", async () => {
    const host = hostOf({
      adapter: new ScriptedAdapter(
        () => successResponse(),
        () => ({
          async *[Symbol.asyncIterator](): AsyncIterator<AdapterStreamEvent> {
            yield {
              event: "error",
              data: {
                trace_id: "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
                span_id: "",
                code: ERROR_CODES.AGENT_TIMEOUT,
                message: "adapter invocation timeout",
              },
            };
          },
        }),
      ),
    });
    const body = validBody({ options: { stream: true, async: false, timeout_ms: 30_000 } });
    const events = await host.openStream(body, new AbortController().signal);
    const collected: AdapterStreamEvent[] = [];
    for await (const event of events) {
      collected.push(event);
    }
    expect(collected.map((event) => event.event)).toEqual(["start", "error"]);
    expect(collected[1]?.data.code).toBe(ERROR_CODES.AGENT_TIMEOUT);
  });

  it("TC-ADAPTER-HOST-16：上游根本没吐完 → 补一个 error(30015) 而不是静默结束", async () => {
    const host = hostOf({
      adapter: new ScriptedAdapter(
        () => successResponse(),
        () => ({
          async *[Symbol.asyncIterator](): AsyncIterator<AdapterStreamEvent> {
            // 上游只吐了半个 delta 就断了。
            yield {
              event: "delta",
              data: {
                trace_id: "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
                span_id: "",
                content: "半句",
              },
            };
          },
        }),
      ),
    });
    const body = validBody({ options: { stream: true, async: false, timeout_ms: 30_000 } });
    const events = await host.openStream(body, new AbortController().signal);
    const collected: AdapterStreamEvent[] = [];
    for await (const event of events) {
      collected.push(event);
    }
    expect(collected.map((event) => event.event)).toEqual(["start", "delta", "error"]);
    expect(collected[2]?.data.code).toBe(ERROR_CODES.STREAM_PROTOCOL_VIOLATION);
  });
});

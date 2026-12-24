/**
 * 流式调用用例测试（`POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream`）。
 *
 * ## 覆盖的契约测试编号
 *
 * | 编号                | 断言                                                                    |
 * | ------------------- | ----------------------------------------------------------------------- |
 * | `TC-STREAM-APP-1`   | 能力不支持流式 → `30007`（HTTP 400）                                     |
 * | `TC-STREAM-APP-2`   | D3 项目级并发流连接数超限 → `40007`（HTTP 429）                          |
 * | `TC-STREAM-APP-3`   | 正常流：平台转发事件，并重新打上**平台**的 `trace_id` / `span_id`         |
 * | `TC-STREAM-APP-4`   | 上游 `seq` 回退 → 平台发出 `error` 事件（`30015`）并终止流               |
 * | `TC-STREAM-APP-5`   | 上游未收尾就断开 → 平台发出 `error` 事件（`30015`，断流）                |
 * | `TC-STREAM-APP-6`   | 流结束 → 释放 D3 水位 + 落一条 `call_kind=stream` 的调用记录             |
 * | `TC-STREAM-APP-7`   | D2 计数键用**反查出的** `agent_id`（RQ-18）                              |
 * | `TC-STREAM-APP-8`   | 客户端断开 → 平台向上游投递取消信号（§5.1）                              |
 * | `TC-STREAM-APP-9`   | 参数校验：能力名不合法 / `options.async=true` → `10001`                   |
 * | `TC-STREAM-APP-10`  | D6 请求体超限 → `10007`（HTTP 413）                                      |
 * | `TC-STREAM-APP-11`  | 打开上游流失败 → 抛平台错误，且 D3 水位**不泄漏**                         |
 *
 * 规则 TS-20：用例编号与文件名一一对应，`it()` 标题必须含完整编号。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { AgentInvocationService } from "../../src/application/runtime/agent-invocation.service";
import {
  StreamInvokeAgentUseCase,
  type StreamMessage,
} from "../../src/application/runtime/stream-invoke.usecase";
import type { CapabilityDeclaration } from "../../src/application/runtime/invocation.repository";
import { requestContext } from "../support/fakes";
import {
  FakeCallRecordRepository,
  FakeInvocationCounter,
  FakeInvocationTargetRepository,
  FakeOutboundAgentClient,
  FakeOutboundCredentialResolver,
  invocationRoute,
} from "../support/runtime-fakes";

const CTX = requestContext();
const ROUTE = invocationRoute();
const CAPABILITY = "review";
const PROJECT_ID = "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

const UPSTREAM_TRACE = "tr_01HZY3K9MNPQRSTVWXYZ01234AB";
const UPSTREAM_SPAN = "sp_01HZY3K9MNPQRSTVWXYZ01234AB";

const DEFAULT_OPTIONS = {
  projectQps: 100,
  agentQps: 10,
  maxStreamConnections: 50,
  maxPayloadBytes: 1_048_576,
  rateWindowSeconds: 60,
};

/** D3 并发流连接数的水位作用域键。 */
function streamScope(projectId: string): string {
  return `tenant:${CTX.tenant_id}:project:${projectId}:stream_connections`;
}

/** 构造一个上游 SSE 事件。 */
function upstream(
  name: string,
  data: Record<string, unknown> = {},
): { event: string; data: Record<string, unknown> } {
  return { event: name, data: { trace_id: UPSTREAM_TRACE, span_id: UPSTREAM_SPAN, ...data } };
}

/** 声明一个支持流式的能力。 */
function declareCapability(
  targets: FakeInvocationTargetRepository,
  overrides: Partial<CapabilityDeclaration> = {},
): void {
  const declaration: CapabilityDeclaration = {
    name: CAPABILITY,
    input_schema: { type: "object" },
    output_schema: { type: "object" },
    supports_stream: true,
    supports_async: false,
    dangerous: false,
    ...overrides,
  };
  targets.capabilities.set(ROUTE.version_id, new Map([[CAPABILITY, declaration]]));
}

interface Harness {
  readonly counters: FakeInvocationCounter;
  readonly client: FakeOutboundAgentClient;
  readonly targets: FakeInvocationTargetRepository;
  readonly callRecords: FakeCallRecordRepository;
  readonly useCase: StreamInvokeAgentUseCase;
}

function harness(): Harness {
  const counters = new FakeInvocationCounter();
  const client = new FakeOutboundAgentClient();
  const targets = new FakeInvocationTargetRepository();
  const callRecords = new FakeCallRecordRepository();
  const credentials = new FakeOutboundCredentialResolver();

  declareCapability(targets);

  const invocation = new AgentInvocationService(targets, credentials, client, callRecords);

  return {
    counters,
    client,
    targets,
    callRecords,
    useCase: new StreamInvokeAgentUseCase(invocation, counters, callRecords, DEFAULT_OPTIONS),
  };
}

/** 收集流里的全部消息。 */
async function collect(messages: AsyncIterable<StreamMessage>): Promise<readonly StreamMessage[]> {
  const out: StreamMessage[] = [];
  for await (const message of messages) {
    out.push(message);
  }
  return out;
}

describe("TC-STREAM-APP-1 能力不支持流式", () => {
  it("supports_stream=false → 30007（HTTP 400）", async () => {
    const h = harness();
    declareCapability(h.targets, { supports_stream: false });

    try {
      await h.useCase.execute({ agent_id: ROUTE.agent_id, capability: CAPABILITY, input: {} }, CTX);
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      const platformError = error as { code: number; httpStatus: number };
      expect(platformError.code).toBe(ERROR_CODES.STREAM_UNSUPPORTED);
      expect(platformError.httpStatus).toBe(400);
    }
    expect(h.client.requests).toHaveLength(0);
  });
});

describe("TC-STREAM-APP-2 D3 项目级并发流连接数", () => {
  it("水位已达上限 → 40007（HTTP 429）", async () => {
    const h = harness();
    h.counters.gauges.set(streamScope(PROJECT_ID), 50);

    try {
      await h.useCase.execute({ agent_id: ROUTE.agent_id, capability: CAPABILITY, input: {} }, CTX);
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      const platformError = error as { code: number; httpStatus: number };
      expect(platformError.code).toBe(ERROR_CODES.QUOTA_EXCEEDED);
      expect(platformError.httpStatus).toBe(429);
    }
  });
});

describe("TC-STREAM-APP-3 正常流转发", () => {
  it("转发 start / delta / end，并打上平台的 trace_id 与 span_id", async () => {
    const h = harness();
    h.client.streamEvents = [
      upstream("start", { capability: CAPABILITY }),
      upstream("delta", { seq: 1, content: "审阅结果" }),
      upstream("end", { finish_reason: "stop" }),
    ];

    const outcome = await h.useCase.execute(
      { agent_id: ROUTE.agent_id, capability: CAPABILITY, input: { contract_id: "ct_1" } },
      CTX,
    );
    const messages = await collect(outcome.messages);

    expect(messages.map((item) => item.event)).toEqual(["start", "delta", "end"]);
    for (const message of messages) {
      expect(message.data["trace_id"]).toBe(CTX.trace_id);
      expect(String(message.data["span_id"])).toMatch(/^sp_[0-9A-HJKMNP-TV-Z]{26}$/);
    }
    expect(messages[1]?.data["content"]).toBe("审阅结果");
    expect(messages[1]?.data["seq"]).toBe(1);
  });

  it("上游的 seq 与内容原样透传", async () => {
    const h = harness();
    h.client.streamEvents = [
      upstream("start", { capability: CAPABILITY }),
      upstream("delta", { seq: 7, content: "x" }),
      upstream("delta", { seq: 9, content: "y" }),
      upstream("end"),
    ];

    const outcome = await h.useCase.execute(
      { agent_id: ROUTE.agent_id, capability: CAPABILITY, input: {} },
      CTX,
    );
    const messages = await collect(outcome.messages);

    expect(
      messages.filter((item) => item.event === "delta").map((item) => item.data["seq"]),
    ).toEqual([7, 9]);
  });
});

describe("TC-STREAM-APP-4 上游协议违规", () => {
  it("seq 回退 → 平台发出 error 事件（30015）并终止流", async () => {
    const h = harness();
    h.client.streamEvents = [
      upstream("start", { capability: CAPABILITY }),
      upstream("delta", { seq: 3, content: "a" }),
      upstream("delta", { seq: 2, content: "b" }),
      upstream("end"),
    ];

    const outcome = await h.useCase.execute(
      { agent_id: ROUTE.agent_id, capability: CAPABILITY, input: {} },
      CTX,
    );
    const messages = await collect(outcome.messages);

    const events = messages.map((item) => item.event);
    expect(events).toEqual(["start", "delta", "error"]);
    const last = messages[messages.length - 1];
    expect(last?.data["code"]).toBe(ERROR_CODES.STREAM_PROTOCOL_VIOLATION);
    expect(String(last?.data["message"])).toMatch(/seq/);
    expect(last?.data["trace_id"]).toBe(CTX.trace_id);
  });

  it("上游缺 seq → 同样按 30015 处理", async () => {
    const h = harness();
    h.client.streamEvents = [
      upstream("start", { capability: CAPABILITY }),
      upstream("delta", { content: "无 seq" }),
    ];

    const outcome = await h.useCase.execute(
      { agent_id: ROUTE.agent_id, capability: CAPABILITY, input: {} },
      CTX,
    );
    const messages = await collect(outcome.messages);

    expect(messages[messages.length - 1]?.data["code"]).toBe(ERROR_CODES.STREAM_PROTOCOL_VIOLATION);
  });
});

describe("TC-STREAM-APP-5 上游断流", () => {
  it("未收到 end / error 就结束 → 平台发出 error 事件（30015）", async () => {
    const h = harness();
    h.client.streamEvents = [
      upstream("start", { capability: CAPABILITY }),
      upstream("delta", { seq: 1, content: "a" }),
    ];

    const outcome = await h.useCase.execute(
      { agent_id: ROUTE.agent_id, capability: CAPABILITY, input: {} },
      CTX,
    );
    const messages = await collect(outcome.messages);

    expect(messages.map((item) => item.event)).toEqual(["start", "delta", "error"]);
    expect(messages[messages.length - 1]?.data["code"]).toBe(ERROR_CODES.STREAM_PROTOCOL_VIOLATION);
  });
});

describe("TC-STREAM-APP-6 流结束后的副作用", () => {
  it("释放 D3 水位，并落一条 call_kind=stream 的调用记录", async () => {
    const h = harness();
    h.client.streamEvents = [
      upstream("start", { capability: CAPABILITY }),
      upstream("delta", { seq: 1, content: "a" }),
      upstream("end", { finish_reason: "stop" }),
    ];

    const outcome = await h.useCase.execute(
      { agent_id: ROUTE.agent_id, capability: CAPABILITY, input: {} },
      CTX,
    );
    await collect(outcome.messages);

    expect(h.counters.gauges.get(streamScope(PROJECT_ID))).toBe(0);
    expect(h.callRecords.entries).toHaveLength(1);
    expect(h.callRecords.entries[0]?.call_kind).toBe("stream");
    expect(h.callRecords.entries[0]?.result).toBe("success");
    expect(h.callRecords.entries[0]?.agent_id).toBe(ROUTE.agent_id);
  });
});

describe("TC-STREAM-APP-7 D2 计数键", () => {
  it("用反查出的 agent_id，不用路径参数（RQ-18）", async () => {
    const h = harness();
    const canonical = "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
    const alias = "agt_alias_not_trusted";
    h.targets.aliases.set(alias, canonical);
    h.client.streamEvents = [upstream("start", { capability: CAPABILITY }), upstream("end")];

    await h.useCase.execute({ agent_id: alias, capability: CAPABILITY, input: {} }, CTX);

    expect(h.counters.countedScopes).toContain(`tenant:${CTX.tenant_id}:agent:${canonical}:qps`);
    expect(h.counters.countedScopes).not.toContain(`tenant:${CTX.tenant_id}:agent:${alias}:qps`);
  });
});

describe("TC-STREAM-APP-8 客户端断开", () => {
  it("调用 cancel() → 向上游投递取消信号", async () => {
    const h = harness();
    h.client.streamEvents = [upstream("start", { capability: CAPABILITY })];

    const outcome = await h.useCase.execute(
      { agent_id: ROUTE.agent_id, capability: CAPABILITY, input: {} },
      CTX,
    );
    const delivered = await outcome.cancel();

    expect(delivered).toBe(true);
    expect(h.client.canceledStreams).toHaveLength(1);
    expect(h.client.canceledStreams[0]?.stream_id).toBe(outcome.call_id);
  });
});

describe("TC-STREAM-APP-9 参数校验", () => {
  it("能力名不合法 → 10001", async () => {
    const h = harness();
    await expect(
      h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "Bad-Cap", input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_PARAM });
  });

  it("options.async=true → 10001（流式端点不接受 async）", async () => {
    const h = harness();
    await expect(
      h.useCase.execute(
        {
          agent_id: ROUTE.agent_id,
          capability: CAPABILITY,
          input: {},
          options: { async: true },
        },
        CTX,
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_PARAM });
  });
});

describe("TC-STREAM-APP-10 D6 请求体体积", () => {
  it("超过 1MB → 10007（HTTP 413）", async () => {
    const h = harness();
    const big = { blob: "x".repeat(1_100_000) };

    try {
      await h.useCase.execute(
        { agent_id: ROUTE.agent_id, capability: CAPABILITY, input: big },
        CTX,
      );
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      const platformError = error as { code: number; httpStatus: number };
      expect(platformError.code).toBe(ERROR_CODES.PAYLOAD_TOO_LARGE);
      expect(platformError.httpStatus).toBe(413);
    }
  });
});

describe("TC-STREAM-APP-11 上游流打开失败", () => {
  it("抛平台错误，且 D3 水位不泄漏", async () => {
    const h = harness();
    h.client.streamFailure = new Error("connect ECONNREFUSED");

    await expect(
      h.useCase.execute({ agent_id: ROUTE.agent_id, capability: CAPABILITY, input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.DEPENDENCY_UNAVAILABLE });

    expect(h.counters.gauges.get(streamScope(PROJECT_ID))).toBe(0);
  });
});

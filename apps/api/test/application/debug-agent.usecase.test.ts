/**
 * 调试调用用例测试。
 *
 * ## 覆盖的契约测试编号
 *
 * | 编号                 | 断言                                                                    |
 * | -------------------- | ----------------------------------------------------------------------- |
 * | `TC-DEBUG-APP-1`     | dev / test 环境 → 调用成功，调用记录的 `call_kind='debug'`             |
 * | `TC-DEBUG-APP-2`     | staging / prod 环境 → `40005 ENV_FORBIDDEN`，`details.environment` 必填 |
 * | `TC-DEBUG-APP-3`     | `options.async=true` → `10001`，且**不**发出任何出向请求               |
 * | `TC-DEBUG-APP-4`     | 不接受 `Idempotency-Key`（AI-06）：不落幂等记录                        |
 * | `TC-DEBUG-APP-5`     | 环境闸门在**选路之后**：被拒的调试不占用智能体级速率额度（D2）         |
 *
 * 规则 TS-20：用例编号与文件名一一对应，`it()` 标题必须含完整编号。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { AgentInvocationService } from "@agentvisor/agent-runtime";
import type { CapabilityDeclaration } from "@agentvisor/agent-runtime";
import { DebugAgentUseCase } from "../../src/application/runtime/debug-agent.usecase";
import { InvokeAgentUseCase } from "../../src/application/runtime/invoke-agent.usecase";
import { FakeIdempotencyStore, requestContext } from "../support/fakes";
import {
  FakeCallRecordRepository,
  FakeInvocationCounter,
  FakeInvocationTargetRepository,
  FakeOutboundAgentClient,
  FakeOutboundCredentialResolver,
  invocationRoute,
} from "@agentvisor/agent-runtime/testing";
import { FakeTaskDispatcher, FakeTaskRepository } from "@agentvisor/task-runtime/testing";

const CTX = requestContext();

const ROUTE = invocationRoute();

const DEFAULT_OPTIONS = {
  projectQps: 100,
  agentQps: 10,
  maxInflightStreams: 50,
  maxInflightTasks: 1000,
  maxPayloadBytes: 1_048_576,
  rateWindowSeconds: 60,
};

interface Harness {
  readonly useCase: DebugAgentUseCase;
  readonly targets: FakeInvocationTargetRepository;
  readonly counters: FakeInvocationCounter;
  readonly client: FakeOutboundAgentClient;
  readonly callRecords: FakeCallRecordRepository;
  readonly idempotency: FakeIdempotencyStore;
}

function declareCapability(targets: FakeInvocationTargetRepository): void {
  const declaration: CapabilityDeclaration = {
    name: "review",
    input_schema: { type: "object" },
    output_schema: { type: "object" },
    supports_stream: false,
    supports_async: false,
    dangerous: false,
  };
  targets.capabilities.set(ROUTE.version_id, new Map([["review", declaration]]));
}

function harness(options: Partial<typeof DEFAULT_OPTIONS> = {}): Harness {
  const targets = new FakeInvocationTargetRepository();
  const counters = new FakeInvocationCounter();
  const client = new FakeOutboundAgentClient();
  const credentials = new FakeOutboundCredentialResolver();
  const callRecords = new FakeCallRecordRepository();
  const tasks = new FakeTaskRepository();
  const dispatcher = new FakeTaskDispatcher();
  const idempotency = new FakeIdempotencyStore();

  declareCapability(targets);

  const invocation = new AgentInvocationService(targets, credentials, client, callRecords);
  const invoke = new InvokeAgentUseCase(invocation, counters, tasks, dispatcher, idempotency, {
    ...DEFAULT_OPTIONS,
    ...options,
  });

  return {
    useCase: new DebugAgentUseCase(invoke),
    targets,
    counters,
    client,
    callRecords,
    idempotency,
  };
}

/** 让路由落在指定环境（`invocationRoute` 的默认环境是 `dev`）。 */
function routeInEnvironment(targets: FakeInvocationTargetRepository, environment: string): void {
  targets.candidates = {
    capable: [invocationRoute({ environment_name: environment })],
    enabled_count: 1,
    disabled_count: 0,
  };
}

describe("TC-DEBUG-APP-1 调试调用成功", () => {
  it("dev 环境 → 调用成功，调用记录的 call_kind 是 debug", async () => {
    const h = harness();

    const result = await h.useCase.execute(
      { agent_id: ROUTE.agent_id, capability: "review", input: { contract_id: "ct_8842" } },
      CTX,
    );

    expect(result.kind).toBe("sync");
    expect(h.callRecords.entries).toHaveLength(1);
    expect(h.callRecords.entries[0]?.call_kind).toBe("debug");
    expect(h.callRecords.entries[0]?.result).toBe("success");
    expect(h.client.requests).toHaveLength(1);
  });

  it("配套审计事件的动作是 agent.debug_invoke（A-01 / A-12）", async () => {
    const h = harness();

    await h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX);

    expect(h.callRecords.audits).toHaveLength(1);
    expect(h.callRecords.audits[0]?.action).toBe("agent.debug_invoke");
    expect(h.callRecords.audits[0]?.resource_type).toBe("call");
    expect(h.callRecords.audits[0]?.resource_id).toBe(h.callRecords.entries[0]?.call_id);
    // A-15：详情只写元信息。
    expect(Object.keys(h.callRecords.audits[0]?.detail ?? {}).sort()).toEqual([
      "call_kind",
      "duration_ms",
      "result",
    ]);
    expect(h.callRecords.audits[0]?.detail["call_kind"]).toBe("debug");
  });

  it("test 环境 → 同样放行（调试闸门允许 dev 与 test 两个环境）", async () => {
    const h = harness();
    routeInEnvironment(h.targets, "test");

    const result = await h.useCase.execute(
      { agent_id: ROUTE.agent_id, capability: "review", input: {} },
      CTX,
    );

    expect(result.kind).toBe("sync");
    expect(h.callRecords.entries[0]?.call_kind).toBe("debug");
  });
});

describe("TC-DEBUG-APP-2 环境闸门", () => {
  it("prod 环境 → 40005 ENV_FORBIDDEN，且 details.environment 是 prod", async () => {
    const h = harness();
    routeInEnvironment(h.targets, "prod");

    try {
      await h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX);
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      const platformError = error as {
        code: number;
        httpStatus: number;
        details: Record<string, unknown>;
      };
      expect(platformError.code).toBe(ERROR_CODES.ENV_FORBIDDEN);
      expect(platformError.httpStatus).toBe(403);
      expect(platformError.details["environment"]).toBe("prod");
    }

    // 被闸门拦下的调试**不**产生出向请求。
    expect(h.client.requests).toHaveLength(0);
    expect(h.callRecords.entries).toHaveLength(0);
  });

  it("被环境闸门拦下时不写审计（调用根本没发生）", async () => {
    const h = harness();
    routeInEnvironment(h.targets, "prod");

    await expect(
      h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.ENV_FORBIDDEN });

    expect(h.callRecords.entries).toHaveLength(0);
    expect(h.callRecords.audits).toHaveLength(0);
  });

  it("staging 环境 → 同样被拒", async () => {
    const h = harness();
    routeInEnvironment(h.targets, "staging");

    await expect(
      h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.ENV_FORBIDDEN });
  });
});

describe("TC-DEBUG-APP-3 异步不被接受", () => {
  it("options.async=true → 10001，且不触达上游", async () => {
    const h = harness();

    await expect(
      h.useCase.execute(
        { agent_id: ROUTE.agent_id, capability: "review", input: {}, options: { async: true } },
        CTX,
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_PARAM });

    expect(h.client.requests).toHaveLength(0);
    expect(h.callRecords.entries).toHaveLength(0);
  });
});

describe("TC-DEBUG-APP-4 不接受幂等键", () => {
  it("调试命令里没有幂等键字段——不落任何幂等记录", async () => {
    const h = harness();

    await h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX);

    expect(h.idempotency.saveCount).toBe(0);
    expect(h.idempotency.saved.size).toBe(0);
  });
});

describe("TC-DEBUG-APP-5 闸门位置", () => {
  it("被环境闸门拦下的调试不占用智能体级速率额度（D2）", async () => {
    // D2 的计数在选路**之后**才发生；闸门在选路与 D2 之间，
    // 所以被拒的调试不会消耗 agent 级 QPS 额度。
    const h = harness({ agentQps: 0 });
    routeInEnvironment(h.targets, "prod");

    await expect(
      h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.ENV_FORBIDDEN });

    const agentScopes = h.counters.countedScopes.filter((scope) => scope.includes(":agent:"));
    expect(agentScopes).toHaveLength(0);
  });
});

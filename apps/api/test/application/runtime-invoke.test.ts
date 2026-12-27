/**
 * 调用用例测试（同步 / 异步受理）。
 *
 * ## 覆盖的契约测试编号
 *
 * | 编号                | 断言                                                                     |
 * | ------------------- | ------------------------------------------------------------------------ |
 * | `TC-INVOKE-APP-1`  | 同步调用成功 → 返回 `data`，并落一条 `success` 的调用记录                 |
 * | `TC-INVOKE-APP-2`  | 能力不支持流式 → `30007`；不支持异步 → `30008`                          |
 * | `TC-INVOKE-APP-3`  | 能力名非法 / `stream` 与 `async` 互斥 / 同步端点不接受 `stream=true` → `10001` |
 * | `TC-INVOKE-APP-4`  | D1 项目级 QPS 超限 → `10006`                                             |
 * | `TC-INVOKE-APP-5`  | D2 智能体级 QPS 的计数键用**反查出的** agent_id（RQ-18）                 |
 * | `TC-INVOKE-APP-6`  | D4 在途异步任务数超限 → `40007`                                           |
 * | `TC-INVOKE-APP-7`  | 智能体自身并发超限 → `30006`（**不是** 429）                             |
 * | `TC-INVOKE-APP-8`  | D6 请求体超限 → `10007`（HTTP 413）                                      |
 * | `TC-INVOKE-APP-9`  | 异步受理 → 落 `pending` 任务、占用 D4 水位、投递执行器、返回 `poll_url`   |
 * | `TC-INVOKE-APP-10` | 幂等：同 key 同 body → 重放首次结果；不同 body → `10010`                  |
 * | `TC-INVOKE-APP-11` | 选路失败的四种分流：`20013` / `20014` / `30001` / `30014`                 |
 * | `TC-INVOKE-APP-12` | 智能体 200 + 非 0 code → 平台侧**非 2xx**（C-12 / C-53），记 `biz_error`   |
 * | `TC-INVOKE-APP-13` | 智能体返回非法包络 → `30005`；输出不符 schema → `30013`                 |
 * | `TC-INVOKE-APP-14` | 出向凭证缺失 → `20003`，且**不发出**任何出向请求                        |
 *
 * 规则 TS-20：用例编号与文件名一一对应，`it()` 标题必须含完整编号。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { AgentInvocationService } from "@agentvisor/agent-runtime";
import { InvokeAgentUseCase } from "../../src/application/runtime/invoke-agent.usecase";
import type { CapabilityDeclaration } from "@agentvisor/agent-runtime";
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
  readonly useCase: InvokeAgentUseCase;
  readonly targets: FakeInvocationTargetRepository;
  readonly counters: FakeInvocationCounter;
  readonly client: FakeOutboundAgentClient;
  readonly credentials: FakeOutboundCredentialResolver;
  readonly callRecords: FakeCallRecordRepository;
  readonly tasks: FakeTaskRepository;
  readonly dispatcher: FakeTaskDispatcher;
  readonly idempotency: FakeIdempotencyStore;
}

function declareCapability(
  targets: FakeInvocationTargetRepository,
  overrides: Partial<CapabilityDeclaration> = {},
): void {
  const name = overrides.name ?? "review";
  const declaration: CapabilityDeclaration = {
    name,
    input_schema: { type: "object" },
    output_schema: { type: "object" },
    supports_stream: false,
    supports_async: false,
    dangerous: false,
    ...overrides,
  };
  const byVersion = targets.capabilities.get(ROUTE.version_id) ?? new Map();
  byVersion.set(name, declaration);
  targets.capabilities.set(ROUTE.version_id, byVersion);
}

function harness(
  options: Partial<typeof DEFAULT_OPTIONS> = {},
  declare: Partial<CapabilityDeclaration> = {},
): Harness {
  const targets = new FakeInvocationTargetRepository();
  const counters = new FakeInvocationCounter();
  const client = new FakeOutboundAgentClient();
  const credentials = new FakeOutboundCredentialResolver();
  const callRecords = new FakeCallRecordRepository();
  const tasks = new FakeTaskRepository();
  const dispatcher = new FakeTaskDispatcher();
  const idempotency = new FakeIdempotencyStore();

  declareCapability(targets, declare);

  const invocation = new AgentInvocationService(targets, credentials, client, callRecords);
  const useCase = new InvokeAgentUseCase(invocation, counters, tasks, dispatcher, idempotency, {
    ...DEFAULT_OPTIONS,
    ...options,
  });

  return {
    useCase,
    targets,
    counters,
    client,
    credentials,
    callRecords,
    tasks,
    dispatcher,
    idempotency,
  };
}

/** 智能体侧的成功包络原文。 */
function agentEnvelope(data: unknown = { ok: true }): string {
  return JSON.stringify({
    code: 0,
    message: "success",
    data,
    trace_id: CTX.trace_id,
    request_id: CTX.request_id,
    timestamp: "2026-12-12T10:00:00Z",
  });
}

describe("TC-INVOKE-APP-1 同步调用成功", () => {
  it("返回归一化后的 data，并落一条 result=success 的调用记录", async () => {
    const h = harness();
    h.client.response = {
      status: 200,
      body: agentEnvelope({ summary: "42 条意见" }),
      headers: {},
      elapsed_ms: 31,
    };

    const result = await h.useCase.execute(
      { agent_id: ROUTE.agent_id, capability: "review", input: { contract_id: "ct_8842" } },
      CTX,
    );

    expect(result.kind).toBe("sync");
    if (result.kind !== "sync") {
      return;
    }
    expect(result.data).toEqual({ summary: "42 条意见" });

    expect(h.callRecords.entries).toHaveLength(1);
    const record = h.callRecords.entries[0];
    expect(record?.result).toBe("success");
    expect(record?.call_kind).toBe("invoke");
    expect(record?.agent_id).toBe(ROUTE.agent_id);
    expect(record?.version_id).toBe(ROUTE.version_id);
    expect(record?.hit_weight).toBe(ROUTE.weight);
    expect(record?.caller_id).toBe(CTX.subject);
  });

  it("配套审计事件的动作是 agent.invoke，且详情只写元信息（A-01 / A-15）", async () => {
    const h = harness();
    await h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX);

    expect(h.callRecords.audits).toHaveLength(1);
    expect(h.callRecords.audits[0]?.action).toBe("agent.invoke");
    expect(h.callRecords.audits[0]?.resource_type).toBe("call");
    expect(h.callRecords.audits[0]?.resource_id).toBe(h.callRecords.entries[0]?.call_id);
    const detail = h.callRecords.audits[0]?.detail ?? {};
    expect(Object.keys(detail).sort()).toEqual(["call_kind", "duration_ms", "result"]);
    expect(detail["call_kind"]).toBe("invoke");
  });

  it("出向请求带上平台链路头与能力名", async () => {
    const h = harness();
    await h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX);

    const request = h.client.requests[0];
    expect(request?.url).toBe("http://agent.internal.example.com/v1/invoke");
    expect(request?.headers["X-Platform-Trace-Id"]).toBe(CTX.trace_id);
    expect(request?.headers["X-Platform-Request-Id"]).toBe(CTX.request_id);
    expect(request?.headers["X-Platform-Agent-Id"]).toBe(ROUTE.agent_id);
    expect(request?.headers["X-Platform-Capability"]).toBe("review");
  });
});

describe("TC-INVOKE-APP-2 能力开关", () => {
  it("请求 async 但能力不支持 → 30008", async () => {
    const h = harness({}, { supports_async: false });
    await expect(
      h.useCase.execute(
        { agent_id: ROUTE.agent_id, capability: "review", input: {}, options: { async: true } },
        CTX,
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.ASYNC_UNSUPPORTED });
  });

  it("能力不支持流式时，**同步端点**不判流式（30007 属于 /invoke/stream 端点）", async () => {
    // C-110：流式由独立端点承载；同步端点的 `stream=true` 在参数校验阶段就
    // 以 10001 拒绝，能力开关在同步链路上没有判定点。
    const h = harness({}, { supports_stream: false });
    const result = await h.useCase.execute(
      { agent_id: ROUTE.agent_id, capability: "review", input: {} },
      CTX,
    );
    expect(result.kind).toBe("sync");
  });
});

describe("TC-INVOKE-APP-3 参数校验", () => {
  it("能力名不匹配 ^[a-z][a-z0-9_]{1,63}$ → 10001", async () => {
    const h = harness();
    await expect(
      h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "Review", input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_PARAM });
  });

  it("stream 与 async 同时为 true → 10001", async () => {
    const h = harness();
    await expect(
      h.useCase.execute(
        {
          agent_id: ROUTE.agent_id,
          capability: "review",
          input: {},
          options: { stream: true, async: true },
        },
        CTX,
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_PARAM });
  });

  it("同步端点收到 stream=true → 10001（提示改用流式端点）", async () => {
    const h = harness();
    await expect(
      h.useCase.execute(
        { agent_id: ROUTE.agent_id, capability: "review", input: {}, options: { stream: true } },
        CTX,
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_PARAM });
  });

  it("timeout_ms 越界 → 10001", async () => {
    const h = harness();
    await expect(
      h.useCase.execute(
        {
          agent_id: ROUTE.agent_id,
          capability: "review",
          input: {},
          options: { timeout_ms: 10 },
        },
        CTX,
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_PARAM });
  });
});

describe("TC-INVOKE-APP-4 D1 项目级 QPS 超限 → 10006", () => {
  it("额度为 0 时第一次请求即被拒", async () => {
    const h = harness({ projectQps: 0 });
    await expect(
      h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.RATE_LIMITED });
    expect(h.client.requests).toHaveLength(0);
  });
});

describe("TC-INVOKE-APP-5 D2 计数键用反查出的 agent_id（RQ-18）", () => {
  it("路径里是别名时，计数键用服务端反查出来的规范 agent_id", async () => {
    const h = harness();
    const canonical = "agt_2K8QF3M5T7X9B1C3D5F7H9J2M4";
    // 路径里的 agent_id 是别名（AS-07：路径参数不可信），服务端反查出规范 ID。
    h.targets.aliases.set("agt_alias_not_trusted", canonical);
    h.targets.scope = {
      agent_id: canonical,
      project_id: CTX.project_id,
      tenant_id: CTX.tenant_id,
      status: "active",
    };
    h.targets.candidates = {
      capable: [invocationRoute({ agent_id: canonical })],
      enabled_count: 1,
      disabled_count: 0,
    };

    await h.useCase.execute(
      { agent_id: "agt_alias_not_trusted", capability: "review", input: {} },
      CTX,
    );

    const agentScopes = h.counters.countedScopes.filter((scope) => scope.includes(":agent:"));
    expect(agentScopes.length).toBeGreaterThan(0);
    for (const scope of agentScopes) {
      expect(scope).toContain(canonical);
      expect(scope).not.toContain("agt_alias_not_trusted");
    }
  });
});

describe("TC-INVOKE-APP-6 D4 在途异步任务数超限 → 40007", () => {
  it("额度为 0 时异步受理被拒", async () => {
    const h = harness({ maxInflightTasks: 0 }, { supports_async: true });
    await expect(
      h.useCase.execute(
        { agent_id: ROUTE.agent_id, capability: "review", input: {}, options: { async: true } },
        CTX,
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.QUOTA_EXCEEDED });
    expect(h.tasks.tasks.size).toBe(0);
  });
});

describe("TC-INVOKE-APP-7 智能体自身并发超限 → 30006", () => {
  it("max_concurrency 为 0 时被拒，且**不是** 429", async () => {
    const h = harness();
    h.targets.candidates = {
      capable: [invocationRoute({ max_concurrency: 0 })],
      enabled_count: 1,
      disabled_count: 0,
    };

    try {
      await h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX);
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      const platformError = error as { code: number; httpStatus: number };
      expect(platformError.code).toBe(ERROR_CODES.AGENT_OVERLOADED);
      expect(platformError.httpStatus).toBe(503);
    }
  });
});

describe("TC-INVOKE-APP-8 D6 请求体超限 → 10007", () => {
  it("请求体超过上限时拒绝，且是 413 而不是 429", async () => {
    const h = harness({ maxPayloadBytes: 10 });
    try {
      await h.useCase.execute(
        { agent_id: ROUTE.agent_id, capability: "review", input: { blob: "x".repeat(100) } },
        CTX,
      );
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      const platformError = error as { code: number; httpStatus: number };
      expect(platformError.code).toBe(ERROR_CODES.PAYLOAD_TOO_LARGE);
      expect(platformError.httpStatus).toBe(413);
    }
    expect(h.client.requests).toHaveLength(0);
  });
});

describe("TC-INVOKE-APP-9 异步受理", () => {
  it("options.async=true → 受理响应只有三项字段，且任务处于 pending", async () => {
    const h = harness({}, { supports_async: true });

    const result = await h.useCase.execute(
      {
        agent_id: ROUTE.agent_id,
        capability: "review",
        input: { contract_id: "ct_8842" },
        options: { async: true },
      },
      CTX,
    );

    expect(result.kind).toBe("async");
    if (result.kind !== "async") {
      return;
    }
    expect(result.status).toBe("pending");
    expect(result.poll_url).toBe(`/v1/tasks/${result.task_id}`);
    expect(Object.keys(result).sort()).toEqual(["kind", "poll_url", "status", "task_id"]);

    const task = h.tasks.tasks.get(result.task_id);
    expect(task?.status).toBe("pending");
    expect(task?.agent_id).toBe(ROUTE.agent_id);
    expect(task?.deployment_id).toBe(ROUTE.deployment_id);
    expect(task?.capability).toBe("review");
    // 受理载荷 = 幂等摘要的同一个 body：执行器据此重放调用（C-108），
    // 所以 `options` 必须在里面（`timeout_ms` 是执行时要用的）。
    expect(task?.request_payload).toEqual({
      capability: "review",
      input: { contract_id: "ct_8842" },
      options: { async: true },
    });

    // RQ-19：额度在**受理时**占用。
    const scope = `tenant:${CTX.tenant_id}:project:${CTX.project_id}:inflight_tasks`;
    expect(h.counters.gauges.get(scope)).toBe(1);
    expect(h.dispatcher.dispatched).toEqual([result.task_id]);
  });
});

describe("TC-INVOKE-APP-10 幂等", () => {
  it("同 key 同 body → 重放首次结果，不再次调用上游", async () => {
    const h = harness();
    const command = {
      agent_id: ROUTE.agent_id,
      capability: "review",
      input: { contract_id: "ct_8842" },
      idempotency_key: "k-1",
    };

    const first = await h.useCase.execute(command, CTX);
    const second = await h.useCase.execute(command, CTX);

    expect(second.kind).toBe("sync");
    if (second.kind !== "sync" || first.kind !== "sync") {
      return;
    }
    expect(second.data).toEqual(first.data);
    // 上游只被调用了一次。
    expect(h.client.requests).toHaveLength(1);
  });

  it("同 key 不同 body → 10010，且第二次未被执行", async () => {
    const h = harness();
    await h.useCase.execute(
      {
        agent_id: ROUTE.agent_id,
        capability: "review",
        input: { contract_id: "ct_1" },
        idempotency_key: "k-1",
      },
      CTX,
    );

    await expect(
      h.useCase.execute(
        {
          agent_id: ROUTE.agent_id,
          capability: "review",
          input: { contract_id: "ct_2" },
          idempotency_key: "k-1",
        },
        CTX,
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT });

    expect(h.client.requests).toHaveLength(1);
  });
});

describe("TC-INVOKE-APP-11 选路失败的四种分流", () => {
  it("智能体不存在 → 20013", async () => {
    const h = harness();
    h.targets.scope = null;
    await expect(
      h.useCase.execute({ agent_id: "agt_missing", capability: "review", input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.AGENT_NOT_FOUND });
  });

  it("部署被显式禁用 → 20014（不是 30001）", async () => {
    const h = harness();
    h.targets.candidates = { capable: [], enabled_count: 0, disabled_count: 1 };
    await expect(
      h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.AGENT_DISABLED });
  });

  it("没有任何 enabled 部署 → 30001", async () => {
    const h = harness();
    h.targets.candidates = { capable: [], enabled_count: 0, disabled_count: 0 };
    await expect(
      h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.AGENT_OFFLINE });
  });

  it("没有候选部署声明该能力 → 30014", async () => {
    const h = harness();
    h.targets.candidates = { capable: [], enabled_count: 1, disabled_count: 0 };
    await expect(
      h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.CAPABILITY_NOT_FOUND });
  });
});

describe("TC-INVOKE-APP-12 智能体业务错误", () => {
  it("智能体 200 + 非 0 code → 平台侧抛错（HTTP 非 2xx），并记 biz_error", async () => {
    const h = harness();
    h.client.response = {
      status: 200,
      body: JSON.stringify({
        code: 30003,
        message: "capability unsupported",
        data: null,
        trace_id: CTX.trace_id,
        request_id: CTX.request_id,
        timestamp: "2026-12-12T10:00:00Z",
      }),
      headers: {},
      elapsed_ms: 9,
    };

    try {
      await h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX);
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      const platformError = error as { code: number; httpStatus: number };
      expect(platformError.code).toBe(30003);
      expect(platformError.httpStatus).toBe(400);
    }

    const record = h.callRecords.entries[0];
    expect(record?.result).toBe("biz_error");
    expect(record?.biz_code).toBe(30003);
    expect(record?.http_status).toBe(200);
  });
});

describe("TC-INVOKE-APP-13 上游响应非法", () => {
  it("响应不是合法 JSON → 30005", async () => {
    const h = harness();
    h.client.response = { status: 200, body: "<html>oops</html>", headers: {}, elapsed_ms: 4 };

    await expect(
      h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.AGENT_BAD_RESPONSE });

    expect(h.callRecords.entries[0]?.result).toBe("platform_error");
  });

  it("输出不符 output_schema → 30013", async () => {
    const h = harness();
    h.targets.capabilities.set(
      ROUTE.version_id,
      new Map([
        [
          "review",
          {
            name: "review",
            input_schema: { type: "object" },
            output_schema: {
              type: "object",
              required: ["summary"],
              properties: { summary: { type: "string" } },
            },
            supports_stream: false,
            supports_async: false,
            dangerous: false,
          },
        ],
      ]),
    );
    h.client.response = {
      status: 200,
      body: agentEnvelope({ nope: 1 }),
      headers: {},
      elapsed_ms: 4,
    };

    await expect(
      h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.OUTPUT_SCHEMA_VIOLATION });
  });
});

describe("TC-INVOKE-APP-14 出向凭证缺失", () => {
  it("需要凭证但解析不到 → 20003，且不发出任何出向请求", async () => {
    const h = harness();
    h.targets.candidates = {
      capable: [invocationRoute({ auth_type: "api_key", secret_ref: "secret://x/y" })],
      enabled_count: 1,
      disabled_count: 0,
    };
    h.credentials.auth = null;

    await expect(
      h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX),
    ).rejects.toMatchObject({ code: ERROR_CODES.CREDENTIAL_INVALID });

    expect(h.client.requests).toHaveLength(0);
  });
});

describe("TC-INVOKE-APP-15 凭证请求头名来自 Manifest", () => {
  it("Manifest 声明了 auth.header → 出向请求带上该头名", async () => {
    const h = harness();
    h.targets.candidates = {
      capable: [
        invocationRoute({
          auth_type: "api_key",
          auth_header: "X-Agent-Key",
          secret_ref: "secret://x/y",
        }),
      ],
      enabled_count: 1,
      disabled_count: 0,
    };
    h.credentials.auth = { type: "api_key", header_name: undefined, secret: "sk_live_ab12" };

    await h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX);

    expect(h.client.requests[0]?.auth.header_name).toBe("X-Agent-Key");
  });

  it("Manifest 没声明 auth.header → 走 Authorization", async () => {
    const h = harness();
    h.targets.candidates = {
      capable: [invocationRoute({ auth_type: "api_key", secret_ref: "secret://x/y" })],
      enabled_count: 1,
      disabled_count: 0,
    };
    h.credentials.auth = { type: "api_key", header_name: undefined, secret: "sk_live_ab12" };

    await h.useCase.execute({ agent_id: ROUTE.agent_id, capability: "review", input: {} }, CTX);

    expect(h.client.requests[0]?.auth.header_name).toBeUndefined();
  });
});

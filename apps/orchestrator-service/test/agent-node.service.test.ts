/**
 * 编排 `agent` 节点的**应用服务**单元测试。
 *
 * 覆盖的是编排契约 §2.1 里那条最要紧的治理语义：
 *
 *   **危险能力必须在节点上显式 `allow_dangerous: true` 才放行**——
 *   闸门在**运行期**（ADR-0004 决策 3），不在保存期。
 *
 * 契约测试用例 **TC-ORC-DANGER-1**（`docs/engineering/testing/contract-testing.md` §6）
 * 就是这一条：同一个危险能力节点，不放行 → **执行期失败**；放行 → 执行期成功。
 * 这里用单元测试把它钉住。
 *
 * ## 为什么这里**不**用 HTTP mock
 *
 * 闸门在**发起调用之前**：被拦下时**一次 HTTP 都不发**。
 * 所以断言的对象是"出向客户端有没有被调用过"，而不是"发了什么请求"。
 * 这也是这条治理规则的价值所在——拦在前面比拦在后面便宜得多。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";
import type {
  AgentInvocationScope,
  CapabilityDeclaration,
  InvocationCandidates,
  InvocationRoute,
  OutboundAgentClient,
  OutboundAuth,
  OutboundCredentialResolver,
  OutboundInvokeRequest,
  OutboundInvokeResponse,
  OutboundStreamEvent,
} from "@agentvisor/agent-runtime";

import { AgentNodeService, type AgentNodeRequest } from "../src/application/agent-node.service";
import type {
  OrchestrationCallRecordEntry,
  OrchestrationCallRecordRepository,
} from "../src/application/call-record.repository";
import type {
  OrchestrationSubflowDefinition,
  OrchestrationTargetRepository,
} from "../src/application/orchestration-target.repository";

/** 假的作用域（编排发起，主体是 `orchestration:<id>`）。 */
const ctx: RequestContext = {
  tenant_id: "tenant-1",
  project_id: "project-1",
  subject: "orchestration:orc_1",
  principal_type: "platform",
  roles: [],
  trace_id: "trace-1",
  request_id: "exec_1",
};

/** 造一条路由。 */
function makeRoute(overrides: Partial<InvocationRoute> = {}): InvocationRoute {
  return {
    deployment_id: "dep-1",
    agent_id: "agent-1",
    version_id: "ver-1",
    weight: 100,
    instance_id: "inst-1",
    environment_id: "env-1",
    environment_name: "prod",
    agent_name: "reviewer",
    agent_version: "1.0.0",
    health_path: "/healthz",
    protocol: "http",
    streaming: false,
    async_task: false,
    adapter_id: "",
    adapter_config: {},
    base_url: "http://agent.internal",
    invoke_path: "/v1/invoke",
    contract_mode: "native",
    timeout_ms: 30_000,
    max_concurrency: 0,
    rate_limit_qps: 0,
    auth_type: "none",
    auth_header: undefined,
    secret_ref: undefined,
    config: {},
    ...overrides,
  };
}

/** 造一条能力声明。 */
function makeCapability(overrides: Partial<CapabilityDeclaration> = {}): CapabilityDeclaration {
  return {
    name: "write",
    input_schema: { type: "object" },
    output_schema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
    supports_stream: false,
    supports_async: false,
    dangerous: false,
    ...overrides,
  };
}

/** 假的目标仓储（选路结果全部由测试给定）。 */
class FakeTargetRepository implements OrchestrationTargetRepository {
  public agent: AgentInvocationScope | null = {
    agent_id: "agent-1",
    project_id: "project-1",
    tenant_id: "tenant-1",
    status: "active",
  };
  public candidates: InvocationCandidates = {
    capable: [makeRoute()],
    enabled_count: 1,
    disabled_count: 0,
  };
  public capability: CapabilityDeclaration | null = makeCapability();

  async findAgent(_ctx: RequestContext): Promise<AgentInvocationScope | null> {
    return this.agent;
  }

  async listCandidates(_ctx: RequestContext): Promise<InvocationCandidates> {
    return this.candidates;
  }

  async findCapability(_ctx: RequestContext): Promise<CapabilityDeclaration | null> {
    return this.capability;
  }

  async findPinnedDeployment(_ctx: RequestContext): Promise<InvocationRoute | null> {
    return this.candidates.capable[0] ?? null;
  }

  async findSubflow(_ctx: RequestContext): Promise<OrchestrationSubflowDefinition | null> {
    return null;
  }
}

/** 假的调用记录仓储（只记，不落库）。 */
class FakeCallRecordRepository implements OrchestrationCallRecordRepository {
  public readonly entries: OrchestrationCallRecordEntry[] = [];

  async insert(_ctx: RequestContext, entry: OrchestrationCallRecordEntry): Promise<void> {
    this.entries.push(entry);
  }
}

/** 假凭证解析器。 */
class FakeCredentialResolver implements OutboundCredentialResolver {
  public available = true;

  async resolve(): Promise<OutboundAuth | null> {
    return this.available ? { type: "api_key", header_name: "X-Api-Key", secret: "s3cret" } : null;
  }
}

/** 假出向客户端（记录它有没有被调用过）。 */
class FakeOutboundClient implements OutboundAgentClient {
  public readonly requests: OutboundInvokeRequest[] = [];
  public body = JSON.stringify({
    code: ERROR_CODES.OK,
    message: "ok",
    data: { text: "你好" },
    trace_id: "trace-1",
    request_id: "exec_1",
    timestamp: "2026-01-01T00:00:00.000Z",
  });
  public status = 200;

  async invoke(request: OutboundInvokeRequest): Promise<OutboundInvokeResponse> {
    this.requests.push(request);
    return { status: this.status, body: this.body, headers: {}, elapsed_ms: 12 };
  }

  async openStream(): Promise<AsyncIterable<OutboundStreamEvent>> {
    throw new Error("本用例不涉及流式调用");
  }

  async cancel(): Promise<boolean> {
    return false;
  }

  async cancelStream(): Promise<boolean> {
    return false;
  }
}

/** 装配一套被测对象。 */
function buildService(
  overrides: {
    targets?: FakeTargetRepository;
    credentials?: FakeCredentialResolver;
    client?: FakeOutboundClient;
    records?: FakeCallRecordRepository;
  } = {},
): {
  service: AgentNodeService;
  targets: FakeTargetRepository;
  credentials: FakeCredentialResolver;
  client: FakeOutboundClient;
  records: FakeCallRecordRepository;
} {
  const targets = overrides.targets ?? new FakeTargetRepository();
  const credentials = overrides.credentials ?? new FakeCredentialResolver();
  const client = overrides.client ?? new FakeOutboundClient();
  const records = overrides.records ?? new FakeCallRecordRepository();
  return {
    service: new AgentNodeService(targets, credentials, client, records),
    targets,
    credentials,
    client,
    records,
  };
}

/** 一次 `agent` 节点的调用请求。 */
function nodeRequest(overrides: Partial<AgentNodeRequest> = {}): AgentNodeRequest {
  return {
    node_id: "node-1",
    agent_name: "writer",
    agent_id: undefined,
    version: undefined,
    capability: "write",
    input: { prompt: "写点什么" },
    allow_dangerous: false,
    timeout_ms: undefined,
    ...overrides,
  };
}

describe("编排 agent 节点的应用服务（契约 §2.1）", () => {
  it("TC-ORC-DANGER-1：危险能力未置 allow_dangerous 时执行期失败（30016）", async () => {
    // 让能力带上高危标记。
    const targets = new FakeTargetRepository();
    targets.capability = makeCapability({ dangerous: true });
    const { service, client, records } = buildService({ targets });

    const outcome = await service.execute(ctx, nodeRequest(), "env-1");

    expect(outcome.status).toBe("failed");
    expect(outcome.error_code).toBe(ERROR_CODES.DANGEROUS_CAPABILITY_FORBIDDEN);
    expect(outcome.error_message).toContain("allow_dangerous");
    // 闸门在**发起调用之前**：一次 HTTP 都不发。
    expect(client.requests).toHaveLength(0);
    // 仍然要落调用记录（`result='rejected'`），否则这次治理拒绝就"消失"了。
    expect(records.entries).toHaveLength(1);
    expect(records.entries[0]?.result).toBe("rejected");
    expect(records.entries[0]?.call_kind).toBe("orchestration");
    expect(records.entries[0]?.error_message).toContain("allow_dangerous");
  });

  it("TC-ORC-DANGER-4：危险能力置了 allow_dangerous: true 时执行期成功", async () => {
    const targets = new FakeTargetRepository();
    targets.capability = makeCapability({ dangerous: true });
    const { service, client, records } = buildService({ targets });

    const outcome = await service.execute(ctx, nodeRequest({ allow_dangerous: true }), "env-1");

    expect(outcome.status).toBe("succeeded");
    expect(outcome.output).toEqual({ text: "你好" });
    expect(client.requests).toHaveLength(1);
    expect(records.entries[0]?.result).toBe("success");
    expect(records.entries[0]?.call_kind).toBe("orchestration");
  });

  it("普通能力不需要 allow_dangerous", async () => {
    const { service, client } = buildService();

    const outcome = await service.execute(ctx, nodeRequest(), "env-1");

    expect(outcome.status).toBe("succeeded");
    expect(client.requests).toHaveLength(1);
  });

  it("调用记录带上灰度命中的版本与权重（C-21）", async () => {
    const targets = new FakeTargetRepository();
    targets.candidates = {
      capable: [makeRoute({ version_id: "ver-7", weight: 42 })],
      enabled_count: 1,
      disabled_count: 0,
    };
    const { service, records } = buildService({ targets });

    await service.execute(ctx, nodeRequest(), "env-1");

    expect(records.entries[0]?.version_id).toBe("ver-7");
    expect(records.entries[0]?.hit_weight).toBe(42);
    expect(records.entries[0]?.deployment_id).toBe("dep-1");
  });

  it("智能体不存在时报 20013（且不落调用记录——部署都还没定）", async () => {
    const targets = new FakeTargetRepository();
    targets.agent = null;
    const { service, client, records } = buildService({ targets });

    const outcome = await service.execute(ctx, nodeRequest(), "env-1");

    expect(outcome.status).toBe("failed");
    expect(outcome.error_code).toBe(ERROR_CODES.AGENT_NOT_FOUND);
    expect(client.requests).toHaveLength(0);
    expect(records.entries).toHaveLength(0);
  });

  it("智能体被禁用时报 20014（与离线 30001 区分开）", async () => {
    const targets = new FakeTargetRepository();
    targets.candidates = { capable: [], enabled_count: 0, disabled_count: 2 };
    const { service } = buildService({ targets });

    const outcome = await service.execute(ctx, nodeRequest(), "env-1");

    expect(outcome.error_code).toBe(ERROR_CODES.AGENT_DISABLED);
  });

  it("智能体离线时报 30001", async () => {
    const targets = new FakeTargetRepository();
    targets.candidates = { capable: [], enabled_count: 0, disabled_count: 0 };
    const { service } = buildService({ targets });

    const outcome = await service.execute(ctx, nodeRequest(), "env-1");

    expect(outcome.error_code).toBe(ERROR_CODES.AGENT_OFFLINE);
  });

  it("能力未声明时报 30014", async () => {
    const targets = new FakeTargetRepository();
    targets.candidates = { capable: [], enabled_count: 1, disabled_count: 0 };
    const { service } = buildService({ targets });

    const outcome = await service.execute(ctx, nodeRequest(), "env-1");

    expect(outcome.error_code).toBe(ERROR_CODES.CAPABILITY_NOT_FOUND);
  });

  it("输出不符合 output_schema 时报 30013", async () => {
    const { service, client, records } = buildService();
    client.body = JSON.stringify({
      code: ERROR_CODES.OK,
      message: "ok",
      data: { text: 42 },
      trace_id: "trace-1",
      request_id: "exec_1",
      timestamp: "2026-01-01T00:00:00.000Z",
    });

    const outcome = await service.execute(ctx, nodeRequest(), "env-1");

    expect(outcome.status).toBe("failed");
    expect(outcome.error_code).toBe(ERROR_CODES.OUTPUT_SCHEMA_VIOLATION);
    expect(records.entries[0]?.result).toBe("platform_error");
  });

  it("智能体返回 200 + 非 0 码时按业务错误处理（C-53）", async () => {
    const { service, client, records } = buildService();
    client.body = JSON.stringify({
      code: ERROR_CODES.INVALID_PARAM,
      message: "参数不对",
      data: null,
      trace_id: "trace-1",
      request_id: "exec_1",
      timestamp: "2026-01-01T00:00:00.000Z",
    });

    const outcome = await service.execute(ctx, nodeRequest(), "env-1");

    expect(outcome.status).toBe("failed");
    expect(outcome.error_code).toBe(ERROR_CODES.INVALID_PARAM);
    expect(records.entries[0]?.result).toBe("biz_error");
    expect(records.entries[0]?.biz_code).toBe(ERROR_CODES.INVALID_PARAM);
  });

  it("智能体返回非法包络时报 30005", async () => {
    const { service, client, records } = buildService();
    client.body = "这不是 JSON";

    const outcome = await service.execute(ctx, nodeRequest(), "env-1");

    expect(outcome.error_code).toBe(ERROR_CODES.AGENT_BAD_RESPONSE);
    expect(records.entries[0]?.result).toBe("platform_error");
  });

  it("出向凭证不可用时报 20003", async () => {
    const targets = new FakeTargetRepository();
    targets.candidates = {
      capable: [makeRoute({ auth_type: "api_key", secret_ref: "ref-1" })],
      enabled_count: 1,
      disabled_count: 0,
    };
    const credentials = new FakeCredentialResolver();
    credentials.available = false;
    const { service, client, records } = buildService({ targets, credentials });

    const outcome = await service.execute(ctx, nodeRequest(), "env-1");

    expect(outcome.status).toBe("failed");
    expect(outcome.error_code).toBe(ERROR_CODES.CREDENTIAL_INVALID);
    expect(client.requests).toHaveLength(0);
    expect(records.entries[0]?.result).toBe("rejected");
  });

  it("节点超时更紧时按 30017 报（治理层），否则按 30002（传输层）", async () => {
    const targets = new FakeTargetRepository();
    targets.candidates = {
      capable: [makeRoute({ timeout_ms: 30_000 })],
      enabled_count: 1,
      disabled_count: 0,
    };
    const { service, client } = buildService({ targets });
    client.invoke = async (): Promise<OutboundInvokeResponse> => {
      throw new Error("socket timeout exceeded");
    };

    const nodeTimeout = await service.execute(ctx, nodeRequest({ timeout_ms: 1_000 }), "env-1");
    expect(nodeTimeout.error_code).toBe(ERROR_CODES.ORCHESTRATION_NODE_TIMEOUT);

    const manifestTimeout = await service.execute(ctx, nodeRequest(), "env-1");
    expect(manifestTimeout.error_code).toBe(ERROR_CODES.AGENT_TIMEOUT);
  });
});

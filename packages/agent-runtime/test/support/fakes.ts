/**
 * 出向调用切片的**测试替身**。
 *
 * 这些替身实现**真实的端口接口**（`InvocationTargetRepository` /
 * `InvocationCounter` / `OutboundCredentialResolver` / `OutboundAgentClient` /
 * `CallRecordRepository`），而不是接口层的 mock——这样测试才能真正约束
 * 端口契约（方法签名、参数顺序、错误语义）。
 *
 * ## 为什么替身住在**包**里
 *
 * 端口在包里，实现（PostgreSQL / Redis / HTTP）也在包里。替身跟着端口走，
 * 消费方（`apps/api`、`apps/worker-task`）直接 `@agentvisor/agent-runtime/testing`
 * 引入——**一份替身，三处消费**。
 *
 * ## 纪律
 *
 * ① 仓储方法首参是 `ctx: RequestContext`（C-10；本地 lint 规则
 *    `agentvisor/no-missing-request-context` 对 `*Repository` 结尾的类同样生效）；
 * ② 内存实现**不做租户过滤模拟**——租户隔离由 SQL 与 RLS 保证（ES-56），
 *    单元测试只验证应用层把 `ctx` 传到了仓储。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  CallAuditEvent,
  CallRecordEntry,
  CallRecordFilters,
  CallRecordPage,
  CallRecordRepository,
} from "../../src/application/call-record.repository";
import type {
  OutboundAgentClient,
  OutboundInvokeRequest,
  OutboundInvokeResponse,
  OutboundStreamEvent,
} from "../../src/application/outbound-agent.client";
import type {
  OutboundAuth,
  OutboundCredentialResolver,
} from "../../src/application/outbound-credential";
import type {
  AgentInvocationScope,
  CapabilityDeclaration,
  InvocationCandidates,
  InvocationCounter,
  InvocationRoute,
  InvocationTargetRepository,
} from "../../src/application/invocation.repository";
import type {
  AdaptedAgentInvoker,
  AdaptedInvokeRequest,
  AdaptedInvokeResponse,
} from "../../src/application/adapted-agent-invoker";
import type { OutboundAuthType } from "../../src/domain/outbound-auth";

/** 一条路由候选的默认构造。 */
export function invocationRoute(overrides: Partial<InvocationRoute> = {}): InvocationRoute {
  return {
    deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    version_id: "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    weight: 10000,
    instance_id: "inst_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    environment_id: "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    environment_name: "dev",
    agent_name: "reviewer",
    agent_version: "1.0.0",
    health_path: "/healthz",
    protocol: "http",
    streaming: false,
    async_task: false,
    adapter_id: "",
    adapter_config: {},
    base_url: "http://agent.internal.example.com",
    invoke_path: "/v1/invoke",
    contract_mode: "native",
    timeout_ms: 30_000,
    max_concurrency: 10,
    rate_limit_qps: 0,
    auth_type: "none",
    auth_header: undefined,
    secret_ref: undefined,
    config: {},
    ...overrides,
  };
}

/**
 * 一条 `adapted` 契约模式的路由候选。
 *
 * `contract_mode` 为 `adapted` 且声明了 `runtime.adapter`（Profile 标识）——
 * Manifest 校验期就要求这两项，测试里必须一致，否则走的不是同一条路径。
 */
export function adaptedRoute(overrides: Partial<InvocationRoute> = {}): InvocationRoute {
  return invocationRoute({
    contract_mode: "adapted",
    adapter_id: "openai-compatible",
    streaming: true,
    ...overrides,
  });
}

/** 能力声明表的默认构造（`version_id` → 能力名 → 声明）。 */
export function capabilityDeclarations(
  overrides: Partial<CapabilityDeclaration> = {},
): Map<string, CapabilityDeclaration> {
  return new Map([
    [
      "review",
      {
        name: "review",
        input_schema: { type: "object" },
        output_schema: { type: "object" },
        supports_stream: false,
        supports_async: true,
        dangerous: false,
        ...overrides,
      },
    ],
  ]);
}

/** 调用链路的读模型仓储替身。 */
export class FakeInvocationTargetRepository implements InvocationTargetRepository {
  /** 反查到的智能体归属；`null` 表示"不存在或不属于本租户"。 */
  scope: AgentInvocationScope | null = {
    agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    status: "active",
  };

  /** 路由候选集。 */
  candidates: InvocationCandidates = {
    capable: [invocationRoute()],
    enabled_count: 1,
    disabled_count: 0,
  };

  /** 能力声明表：`version_id` → 能力名 → 声明。 */
  readonly capabilities = new Map<string, Map<string, CapabilityDeclaration>>();

  /**
   * 路径别名 → 真实 `agent_id`（AS-07 / RQ-18：路径里的 `agent_id` 不可信）。
   *
   * 仓储按别名反查后返回**规范**的 `agent_id`——应用层的 D2 计数键必须用
   * 这个反查结果，而不是路径参数。
   */
  readonly aliases = new Map<string, string>();

  /** 记录收到的 `ctx`，用于断言仓储确实拿到了租户上下文。 */
  readonly seenContexts: RequestContext[] = [];

  async findAgentScope(ctx: RequestContext, agentId: string): Promise<AgentInvocationScope | null> {
    this.seenContexts.push(ctx);
    const resolved = this.aliases.get(agentId) ?? agentId;
    if (this.scope === null || this.scope.agent_id !== resolved) {
      return null;
    }
    return this.scope;
  }

  async listCandidates(
    ctx: RequestContext,
    agentId: string,
    capability: string,
  ): Promise<InvocationCandidates> {
    this.seenContexts.push(ctx);
    void agentId;
    void capability;
    return this.candidates;
  }

  async findCapability(
    ctx: RequestContext,
    versionId: string,
    capability: string,
  ): Promise<CapabilityDeclaration | null> {
    this.seenContexts.push(ctx);
    const byVersion = this.capabilities.get(versionId);
    return byVersion?.get(capability) ?? null;
  }

  async findRoute(ctx: RequestContext, deploymentId: string): Promise<InvocationRoute | null> {
    this.seenContexts.push(ctx);
    return this.candidates.capable.find((route) => route.deployment_id === deploymentId) ?? null;
  }
}

/** 限流计数替身：滑动窗口计数 + 水位。 */
export class FakeInvocationCounter implements InvocationCounter {
  /** 作用域 → 窗口内计数。 */
  readonly windows = new Map<string, number>();
  /** 作用域 → 水位。 */
  readonly gauges = new Map<string, number>();
  /** 计数作用域键的调用轨迹（用于断言 RQ-18 的键里用的是反查出的 agent_id）。 */
  readonly countedScopes: string[] = [];

  async countInWindow(scope: string, windowSeconds: number, now: Date): Promise<number> {
    this.countedScopes.push(scope);
    void windowSeconds;
    void now;
    const next = (this.windows.get(scope) ?? 0) + 1;
    this.windows.set(scope, next);
    return next;
  }

  async readGauge(scope: string): Promise<number> {
    return this.gauges.get(scope) ?? 0;
  }

  async incrementGauge(scope: string): Promise<number> {
    const next = (this.gauges.get(scope) ?? 0) + 1;
    this.gauges.set(scope, next);
    return next;
  }

  async decrementGauge(scope: string): Promise<void> {
    const next = Math.max(0, (this.gauges.get(scope) ?? 0) - 1);
    this.gauges.set(scope, next);
  }
}

/** 出向凭证解析替身。 */
export class FakeOutboundCredentialResolver implements OutboundCredentialResolver {
  /** 解析结果；`null` 表示"没有可用凭证"。 */
  auth: OutboundAuth | null = { type: "none", header_name: undefined, secret: undefined };

  async resolve(
    ctx: RequestContext,
    request: { agent_id: string; auth_type: OutboundAuthType; secret_ref: string | undefined },
  ): Promise<OutboundAuth | null> {
    void ctx;
    void request;
    return this.auth;
  }
}

/** 出向 HTTP 客户端替身。 */
export class FakeOutboundAgentClient implements OutboundAgentClient {
  /** 同步调用的响应。 */
  response: OutboundInvokeResponse = {
    status: 200,
    body: JSON.stringify({
      code: 0,
      message: "success",
      data: { ok: true },
      trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
      timestamp: "2026-12-12T10:00:00Z",
    }),
    headers: {},
    elapsed_ms: 12,
  };

  /** 同步调用抛出的异常（`null` 表示不抛）。 */
  failure: Error | null = null;

  /** 流式事件序列。 */
  streamEvents: OutboundStreamEvent[] = [];

  /** 流式调用抛出的异常。 */
  streamFailure: Error | null = null;

  /** 取消投递结果。 */
  cancelResult = true;

  /** 收到的请求轨迹。 */
  readonly requests: OutboundInvokeRequest[] = [];
  readonly cancelRequests: unknown[] = [];
  /** 流式取消的投递轨迹（§5.1）。 */
  readonly canceledStreams: {
    readonly url: string;
    readonly headers: Record<string, string>;
    readonly timeout_ms: number;
    readonly trace_id: string;
    readonly stream_id: string;
  }[] = [];

  async invoke(request: OutboundInvokeRequest): Promise<OutboundInvokeResponse> {
    this.requests.push(request);
    if (this.failure !== null) {
      throw this.failure;
    }
    return this.response;
  }

  async openStream(request: OutboundInvokeRequest): Promise<AsyncIterable<OutboundStreamEvent>> {
    this.requests.push(request);
    if (this.streamFailure !== null) {
      throw this.streamFailure;
    }
    const events = this.streamEvents;
    return {
      async *[Symbol.asyncIterator]() {
        for (const event of events) {
          yield event;
        }
      },
    };
  }

  async cancel(request: {
    url: string;
    headers: Record<string, string>;
    timeout_ms: number;
    trace_id: string;
    task_id: string;
  }): Promise<boolean> {
    this.cancelRequests.push(request);
    return this.cancelResult;
  }

  async cancelStream(request: {
    url: string;
    headers: Record<string, string>;
    timeout_ms: number;
    trace_id: string;
    stream_id: string;
  }): Promise<boolean> {
    this.canceledStreams.push(request);
    return this.cancelResult;
  }
}

/**
 * `adapted` 模式的出向调用端口替身（平台 → 适配器宿主）。
 *
 * 它**记录完整请求体**——内部 RPC 的请求体就是契约 §3 的形状，
 * 替身把形状原样存下来，测试才能断言"平台发出去的确实长那样"。
 */
export class FakeAdaptedAgentInvoker implements AdaptedAgentInvoker {
  /** 同步调用的响应。 */
  response: AdaptedInvokeResponse = {
    status: 200,
    body: JSON.stringify({
      code: 0,
      message: "success",
      data: { ok: true },
      trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
      timestamp: "2026-12-25T10:00:00Z",
    }),
    elapsed_ms: 9,
  };

  /** 同步调用抛出的异常（`null` 表示不抛）。 */
  failure: Error | null = null;

  /** 流式事件序列。 */
  streamEvents: OutboundStreamEvent[] = [];

  /** 流式调用抛出的异常。 */
  streamFailure: Error | null = null;

  /** 收到的请求轨迹（**完整请求体**）。 */
  readonly requests: AdaptedInvokeRequest[] = [];

  async invoke(request: AdaptedInvokeRequest): Promise<AdaptedInvokeResponse> {
    this.requests.push(request);
    if (this.failure !== null) {
      throw this.failure;
    }
    return this.response;
  }

  async openStream(request: AdaptedInvokeRequest): Promise<AsyncIterable<OutboundStreamEvent>> {
    this.requests.push(request);
    if (this.streamFailure !== null) {
      throw this.streamFailure;
    }
    const events = this.streamEvents;
    return {
      async *[Symbol.asyncIterator]() {
        for (const event of events) {
          yield event;
        }
      },
    };
  }
}

/** 调用记录仓储替身。 */
export class FakeCallRecordRepository implements CallRecordRepository {
  readonly entries: CallRecordEntry[] = [];
  /** 与调用记录配套的审计事件（A-03：同事务）。 */
  readonly audits: CallAuditEvent[] = [];

  async insert(
    ctx: RequestContext,
    entry: CallRecordEntry,
    audits: readonly CallAuditEvent[],
  ): Promise<void> {
    void ctx;
    this.entries.push(entry);
    this.audits.push(...audits);
  }

  /**
   * 按条件过滤（内存实现）。
   *
   * 复刻了真仓储的**收口语义**：租户、项目、数据范围（`caller_id`），
   * 少一条就是"这个假实现比真实现宽松"，测试反而会漏掉越权。
   */
  async list(
    ctx: RequestContext,
    filters: CallRecordFilters,
    page: number,
    pageSize: number,
  ): Promise<CallRecordPage> {
    const matched = this.entries.filter((entry) => {
      if (entry.tenant_id !== ctx.tenant_id) return false;
      if (entry.project_id !== ctx.project_id) return false;
      if (filters.agent_id !== undefined && entry.agent_id !== filters.agent_id) return false;
      if (filters.capability !== undefined && entry.capability !== filters.capability) return false;
      if (filters.result !== undefined && entry.result !== filters.result) return false;
      if (filters.call_kind !== undefined && entry.call_kind !== filters.call_kind) return false;
      if (filters.caller_id !== undefined && entry.caller_id !== filters.caller_id) return false;
      if (filters.range_start !== undefined && entry.started_at < filters.range_start) return false;
      if (filters.range_end !== undefined && entry.started_at > filters.range_end) return false;
      return true;
    });
    const offset = (page - 1) * pageSize;
    return { items: matched.slice(offset, offset + pageSize), total: matched.length };
  }

  async listByTraceId(ctx: RequestContext, traceId: string): Promise<readonly CallRecordEntry[]> {
    return this.entries
      .filter((entry) => entry.tenant_id === ctx.tenant_id && entry.trace_id === traceId)
      .sort((left, right) => left.started_at.localeCompare(right.started_at));
  }
}

/**
 * 调用链路（`application/runtime`）的**测试替身**。
 *
 * 这些替身实现**真实的端口接口**（`InvocationTargetRepository` /
 * `InvocationCounter` / `OutboundAgentClient` / `CallRecordRepository` /
 * `TaskRepository` / `TaskScopeResolver` / `TaskResultStore` /
 * `TaskDispatcher` / `TaskCancellationDispatcher`），而不是接口层的 mock——
 * 这样测试才能真正约束端口契约（方法签名、参数顺序、错误语义）。
 *
 * 约定：
 *   - 所有仓储方法首参是 `ctx: RequestContext`（C-10；本地 lint 规则
 *     `agentvisor/no-missing-request-context` 对 `*Repository` 结尾的类同样生效）；
 *   - 内存实现不做租户过滤模拟——租户隔离由 SQL 与 RLS 保证（ES-56），
 *     单元测试只验证应用层把 `ctx` 传到了仓储。
 */

import type { RequestContext } from "@agentvisor/tenancy";
import type { TenantDirectoryRepository } from "@agentvisor/health/application";

import type {
  CallRecordEntry,
  CallRecordFilters,
  CallRecordPage,
  CallRecordRepository,
} from "../../src/application/runtime/call-record.repository";
import type {
  AgentInvocationScope,
  CapabilityDeclaration,
  InvocationCandidates,
  InvocationCounter,
  InvocationRoute,
  InvocationTargetRepository,
  OutboundAuth,
  OutboundAuthType,
  OutboundCredentialResolver,
} from "../../src/application/runtime/invocation.repository";
import type {
  OutboundAgentClient,
  OutboundInvokeRequest,
  OutboundInvokeResponse,
  OutboundStreamEvent,
} from "../../src/application/runtime/outbound-agent.client";
import type {
  TaskCancellationDispatcher,
  TaskDispatcher,
  TaskRecord,
  TaskRepository,
  TaskResultStore,
  TaskScope,
  TaskScopeResolver,
  TaskTransitionPatch,
} from "../../src/application/runtime/task.repository";
import type {
  TaskExecutionOutcome,
  TaskExecutor,
} from "../../src/application/runtime/task-executor";
import type { TaskStatus } from "../../src/domain/runtime/task-lifecycle";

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
        ...overrides,
      },
    ],
  ]);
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

/** 调用记录仓储替身。 */
export class FakeCallRecordRepository implements CallRecordRepository {
  readonly entries: CallRecordEntry[] = [];

  async insert(ctx: RequestContext, entry: CallRecordEntry): Promise<void> {
    void ctx;
    this.entries.push(entry);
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

/** 任务仓储替身（含乐观锁）。 */
export class FakeTaskRepository implements TaskRepository {
  readonly tasks = new Map<string, TaskRecord>();

  /** 状态迁移失败时返回 `false`（模拟乐观锁未命中）。 */
  lockMiss = false;

  /** 租户 → 该租户的 `pending` 任务（轮询器用）。 */
  readonly pendingByTenant = new Map<string, TaskRecord[]>();

  /** 租户 → 取任务时抛出的异常（模拟单个租户读不出来）。 */
  readonly listPendingError = new Map<string, Error>();

  /** `listPending` 的调用轨迹。 */
  readonly listPendingCalls: {
    readonly ctx: RequestContext;
    readonly limit: number;
  }[] = [];

  async create(ctx: RequestContext, task: TaskRecord): Promise<void> {
    void ctx;
    this.tasks.set(task.task_id, task);
  }

  async findById(ctx: RequestContext, taskId: string): Promise<TaskRecord | null> {
    void ctx;
    return this.tasks.get(taskId) ?? null;
  }

  async listPending(
    ctx: RequestContext,
    options: { readonly limit: number },
  ): Promise<TaskRecord[]> {
    this.listPendingCalls.push({ ctx, limit: options.limit });
    const failure = this.listPendingError.get(ctx.tenant_id);
    if (failure !== undefined) {
      throw failure;
    }
    return (this.pendingByTenant.get(ctx.tenant_id) ?? []).slice(0, options.limit);
  }

  async transition(
    ctx: RequestContext,
    taskId: string,
    from: readonly TaskStatus[],
    patch: TaskTransitionPatch,
  ): Promise<boolean> {
    void ctx;
    if (this.lockMiss) {
      return false;
    }
    const task = this.tasks.get(taskId);
    if (task === undefined || !from.includes(task.status)) {
      return false;
    }
    this.tasks.set(taskId, { ...task, ...patch });
    return true;
  }
}

/** 租户名录替身（跨租户枚举的唯一合法入口）。 */
export class FakeTenantDirectory implements TenantDirectoryRepository {
  /** 平台上的租户 id。 */
  tenantIds: readonly string[];

  /** 枚举时收到的上下文（用于断言主体类型）。 */
  readonly seen: RequestContext[] = [];

  /** 枚举时抛出的异常。 */
  failure: Error | null = null;

  constructor(tenantIds: readonly string[] = []) {
    this.tenantIds = tenantIds;
  }

  async listTenantIds(ctx: RequestContext): Promise<readonly string[]> {
    this.seen.push(ctx);
    if (this.failure !== null) {
      throw this.failure;
    }
    return this.tenantIds;
  }
}

/** 任务执行替身（轮询器用）。 */
export class FakeTaskExecutor implements TaskExecutor {
  /** 执行轨迹。 */
  readonly calls: { readonly ctx: RequestContext; readonly taskId: string }[] = [];

  /** 任务 id → 执行时抛出的异常。 */
  readonly failures = new Map<string, Error>();

  /** 乐观锁未命中的任务 id（执行器返回 `executed=false`）。 */
  readonly skipped = new Set<string>();

  async execute(ctx: RequestContext, taskId: string): Promise<TaskExecutionOutcome> {
    this.calls.push({ ctx, taskId });
    const failure = this.failures.get(taskId);
    if (failure !== undefined) {
      throw failure;
    }
    if (this.skipped.has(taskId)) {
      return { status: "running", executed: false, call_id: undefined };
    }
    return { status: "succeeded", executed: true, call_id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8" };
  }
}

/** 任务归属反查替身。 */
export class FakeTaskScopeResolver implements TaskScopeResolver {
  scope: TaskScope | null = {
    task_id: "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  };

  async resolveScope(ctx: RequestContext, taskId: string): Promise<TaskScope | null> {
    void ctx;
    if (this.scope === null || this.scope.task_id !== taskId) {
      return null;
    }
    return this.scope;
  }
}

/** 结果外置存储替身。 */
export class FakeTaskResultStore implements TaskResultStore {
  readonly objects: unknown[] = [];
  /** 写失败时抛出的异常。 */
  failure: Error | null = null;

  async put(
    ctx: RequestContext,
    input: { project_id: string; task_id: string; payload: unknown },
  ): Promise<Record<string, unknown>> {
    void ctx;
    if (this.failure !== null) {
      throw this.failure;
    }
    this.objects.push(input.payload);
    return {
      __ref: `s3://agentvisor-results/${input.project_id}/${input.task_id}/result.json`,
    };
  }
}

/** 任务投递替身。 */
export class FakeTaskDispatcher implements TaskDispatcher {
  readonly dispatched: string[] = [];

  async dispatch(ctx: RequestContext, taskId: string): Promise<void> {
    void ctx;
    this.dispatched.push(taskId);
  }
}

/** 任务取消投递替身。 */
export class FakeTaskCancellationDispatcher implements TaskCancellationDispatcher {
  readonly canceled: string[] = [];
  /** 投递结果；`false` 表示失败（只告警不阻断，§6.2）。 */
  result = true;

  async cancel(ctx: RequestContext, taskId: string): Promise<boolean> {
    void ctx;
    this.canceled.push(taskId);
    return this.result;
  }
}

/** 一条任务记录的默认构造。 */
export function taskRecord(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    task_id: "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    call_id: undefined,
    project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    version_id: "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    capability: "review",
    caller_id: "usr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    status: "pending",
    progress: 0,
    result: null,
    error_code: undefined,
    error_message: undefined,
    cancel_failed: false,
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
    request_payload: { capability: "review", input: { contract_id: "ct_8842" } },
    created_at: "2026-12-12T09:00:00.000Z",
    updated_at: "2026-12-12T09:00:00.000Z",
    finished_at: undefined,
    ...overrides,
  };
}

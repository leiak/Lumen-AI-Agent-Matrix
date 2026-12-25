/**
 * 异步任务切片的**测试替身**。
 *
 * 这些替身实现**真实的端口接口**（`TaskRepository` / `TaskScopeResolver` /
 * `TaskResultStore` / `TaskDispatcher` / `TaskCancellationDispatcher` /
 * `TaskExecutor` / `TaskInvocationGateway` / `TaskGaugeCounter` /
 * `TaskTenantDirectory`），而不是接口层的 mock——这样测试才能真正约束
 * 端口契约（方法签名、参数顺序、错误语义）。
 *
 * ## 为什么替身住在**包**里
 *
 * 端口在包里，实现（PostgreSQL / S3）也在包里。替身跟着端口走，
 * 消费方（`apps/api`、`apps/worker-task`）直接 `@agentvisor/task-runtime/testing`
 * 引入——**一份替身，多处消费**。
 *
 * ## 纪律
 *
 * ① 仓储方法首参是 `ctx: RequestContext`（C-10；本地 lint 规则
 *    `agentvisor/no-missing-request-context` 对 `*Repository` 结尾的类同样生效）；
 * ② 内存实现**不做租户过滤模拟**——租户隔离由 SQL 与 RLS 保证（ES-56），
 *    单元测试只验证应用层把 `ctx` 传到了仓储。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { TaskExecutionOutcome, TaskExecutor } from "../../src/application/task-executor";
import type { TaskGaugeCounter } from "../../src/application/task-gauge.counter";
import type {
  TaskInvocationCommand,
  TaskInvocationGateway,
  TaskInvocationOutcome,
} from "../../src/application/task-invocation.gateway";
import type { TaskTenantDirectory } from "../../src/application/task-tenant.directory";
import type {
  TaskCancellationDispatcher,
  TaskDispatcher,
  TaskRecord,
  TaskRepository,
  TaskResultStore,
  TaskScope,
  TaskScopeResolver,
  TaskTransitionPatch,
} from "../../src/application/task.repository";
import type { TaskStatus } from "../../src/domain/task-lifecycle";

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
export class FakeTenantDirectory implements TaskTenantDirectory {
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

/**
 * 出向调用网关替身（执行器用）。
 *
 * 任务切片**不 import** 出向调用切片（ES-14：垂直切片之间禁止互相依赖），
 * 两边靠 `TaskInvocationGateway` 这个**纯形状**端口耦合——所以这里实现
 * 的是本包自己的端口，而不是别人的应用服务。
 */
export class FakeTaskInvocationGateway implements TaskInvocationGateway {
  /** 收到的调用命令轨迹。 */
  readonly commands: TaskInvocationCommand[] = [];

  /** 返回的结果。 */
  outcome: TaskInvocationOutcome = {
    call_id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    data: { ok: true },
    upstream_status: 200,
    elapsed_ms: 42,
    output_bytes: 128,
  };

  /** 调用时抛出的异常（模拟上游失败）。 */
  failure: Error | null = null;

  async invokeLocked(
    ctx: RequestContext,
    command: TaskInvocationCommand,
  ): Promise<TaskInvocationOutcome> {
    void ctx;
    this.commands.push(command);
    if (this.failure !== null) {
      throw this.failure;
    }
    return this.outcome;
  }
}

/** 在途额度计数器替身（释放 D4 配额用）。 */
export class FakeTaskGaugeCounter implements TaskGaugeCounter {
  /** 被释放的作用域轨迹。 */
  readonly decremented: string[] = [];

  async decrementGauge(scope: string): Promise<void> {
    this.decremented.push(scope);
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

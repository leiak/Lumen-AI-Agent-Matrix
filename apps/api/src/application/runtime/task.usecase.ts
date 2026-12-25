/**
 * 异步任务的查询 / 取消用例（`GET /v1/tasks/{task_id}`、
 * `POST /v1/tasks/{task_id}/cancel`）。
 *
 * 契约依据：
 *   - `docs/contracts/stream-async.md` §6.1（取消幂等性与 `30011` 触发条件）、
 *     §6.2（取消失败**只告警不阻断**）、§9.2（查询失败语义）、§9.3（取消接口语义）；
 *   - `docs/contracts/api-index.md` AI-02（C 类路径必须反查 `project_id`）、
 *     AI-21（任务失败也返回 HTTP 200）、§7 D1（项目级 QPS）；
 *   - `docs/domain/state-machines.md` §8（任务状态机与 I-15 / I-17）；
 *   - `docs/security/rate-quota.md` RQ-19（D4 的占用与释放）。
 *
 * 本文件属于 `application` 层：**不含** SQL、不含 NestJS 装饰器、
 * 不含 HTTP 客户端（工程规范 ES-10 / ES-11 / ES-12）。
 *
 * ## 为什么 C 类路径必须**反查** `project_id`
 *
 * `/v1/tasks/{task_id}` 的路径里没有 `project_id`（C-32），但 D1 限流的计数键
 * 需要项目维度、鉴权也需要项目维度。所以服务端必须先**反查**任务归属，
 * 再拿反查出来的 `project_id` 做限流与鉴权。
 *
 * 反查不到 → `30012 TASK_NOT_FOUND`（404）：不是"没权限"，而是"这条任务在本租户
 * 视野里不存在"。反过来，若任务存在但调用方对它所属项目没有权限，那是 **403**
 * ——由接口层用反查出来的 `project_id` 做项目鉴权（**不得**用 404 掩盖 403）。
 *
 * ## 查询**永远**成功返回
 *
 * AI-21 / I-17：任务失败时 `GET` 依然返回 HTTP 200，失败信息在
 * `data.status` / `data.error_code` 里。客户端**必须**读 `data.status`。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { evaluateRateLimitCounted } from "../../domain/runtime/limits";
import { decideCancel, taskCanceledError, type TaskStatus } from "@agentvisor/task-runtime/domain";
import type { InvocationCounter } from "@agentvisor/agent-runtime";
import type {
  TaskCancellationDispatcher,
  TaskRecord,
  TaskRepository,
  TaskScopeResolver,
} from "@agentvisor/task-runtime/application";

/** 对外的任务视图（`openapi.yaml` 的 `Task` schema）。 */
export interface TaskView {
  readonly task_id: string;
  readonly status: TaskStatus;
  readonly progress: number;
  /** 结果（> 256KB 时是 `{"__ref":"s3://..."}`，C-56）。 */
  readonly result: Record<string, unknown> | null;
  readonly error_code: number | undefined;
  readonly error_message: string | undefined;
  readonly created_at: string;
  readonly updated_at: string;
  readonly finished_at: string | undefined;
}

/** 用例返回：任务视图 **加上**它归属的项目（供接口层做项目鉴权）。 */
export interface TaskOutcome {
  /** 反查出来的归属项目（AI-02）。 */
  readonly project_id: string;
  readonly task: TaskView;
}

/** 可调参数（默认值来自 `docs/security/rate-quota.md` §2）。 */
export interface TaskQueryOptions {
  /** D1 项目级 QPS（默认 100）。 */
  readonly projectQps: number;
  /** 速率窗口（秒）。 */
  readonly rateWindowSeconds: number;
  /** D4 在途任务上限（取消进入终态时释放额度用，默认 1000）。 */
  readonly maxInflightTasks?: number;
}

/** 加载结果：视图 + 原始记录（取消用例需要原始记录做状态迁移）。 */
interface LoadedTask {
  /** 反查出来的归属项目（AI-02）。 */
  readonly project_id: string;
  /** 原始记录。 */
  readonly record: TaskRecord;
  /** 对外视图。 */
  readonly task: TaskView;
}

/** 任务归属反查 + 取任务 + D1 限流，三者共用的前置步骤。 */
abstract class TaskQueryBase {
  constructor(
    protected readonly tasks: TaskRepository,
    protected readonly scopes: TaskScopeResolver,
    protected readonly counters: InvocationCounter,
    protected readonly options: TaskQueryOptions,
  ) {}

  /**
   * 反查归属 → 取任务 → D1 限流。
   *
   * @throws PlatformError `30012`（任务不存在 / 不属于本租户）/ `10006`（D1 超限）。
   */
  protected async load(ctx: RequestContext, taskId: string): Promise<LoadedTask> {
    const scope = await this.scopes.resolveScope(ctx, taskId);
    if (scope === null) {
      throw new PlatformError(ERROR_CODES.TASK_NOT_FOUND, "任务不存在", { task_id: taskId });
    }

    const task = await this.tasks.findById(ctx, taskId);
    if (task === null) {
      throw new PlatformError(ERROR_CODES.TASK_NOT_FOUND, "任务不存在", { task_id: taskId });
    }

    await this.assertProjectRate(ctx, scope.project_id);
    return { project_id: scope.project_id, record: task, task: toTaskView(task) };
  }

  /** D1 项目级 QPS（计数键用**反查出来的** `project_id`）。 */
  protected async assertProjectRate(ctx: RequestContext, projectId: string): Promise<void> {
    const scope = `tenant:${ctx.tenant_id}:project:${projectId}:qps`;
    const now = new Date();
    const counted = await this.counters.countInWindow(scope, this.options.rateWindowSeconds, now);
    const decision = evaluateRateLimitCounted({
      scope,
      limit: this.options.projectQps,
      counted,
      now,
      window_seconds: this.options.rateWindowSeconds,
    });
    if (!decision.allowed && decision.error !== undefined) {
      throw decision.error;
    }
  }
}

/** 查询任务（`GET /v1/tasks/{task_id}`）。 */
export class GetTaskUseCase extends TaskQueryBase {
  /**
   * 查询任务。
   *
   * **即使任务失败也返回成功**（AI-21 / I-17）——失败信息在 `task.status` 与
   * `task.error_code` 里。
   */
  async execute(command: { readonly task_id: string }, ctx: RequestContext): Promise<TaskOutcome> {
    const loaded = await this.load(ctx, command.task_id);
    return { project_id: loaded.project_id, task: loaded.task };
  }
}

/** 取消任务（`POST /v1/tasks/{task_id}/cancel`）。 */
export class CancelTaskUseCase extends TaskQueryBase {
  constructor(
    tasks: TaskRepository,
    scopes: TaskScopeResolver,
    private readonly cancellation: TaskCancellationDispatcher,
    counters: InvocationCounter,
    options: TaskQueryOptions,
  ) {
    super(tasks, scopes, counters, options);
  }

  /**
   * 取消任务。
   *
   * 判定顺序（§6）：
   *   ① 反查归属与取任务 → 不存在则 `30012`；
   *   ② 终态判定：`succeeded` / `failed` / `timeout` → `30011`（409）；
   *   ③ `canceled` → **幂等成功**，任务内容不变；
   *   ④ `pending` / `running` → 置 `canceled`（乐观锁），释放 D4 额度；
   *   ⑤ 向智能体投递取消——**失败只告警不阻断**（§6.2）。
   *
   * @throws PlatformError `30012` / `30011`。
   */
  async execute(command: { readonly task_id: string }, ctx: RequestContext): Promise<TaskOutcome> {
    const loaded = await this.load(ctx, command.task_id);
    const record = loaded.record;

    const decision = decideCancel(record.status);

    if (decision.kind === "reject") {
      throw taskCanceledError(record.task_id, record.status);
    }

    if (decision.kind === "idempotent") {
      // §6.1：已取消的任务重复取消 → 成功，**任务内容不变**。
      // 因此既不重新投递上游，也不改写 `cancel_failed`。
      return { project_id: loaded.project_id, task: loaded.task };
    }

    const now = new Date().toISOString();
    const moved = await this.tasks.transition(ctx, record.task_id, ["pending", "running"], {
      status: "canceled",
      finished_at: now,
      updated_at: now,
    });

    if (!moved) {
      // 乐观锁未命中：状态刚被别人改过（多半是执行器写入了终态）。
      // 重新读一次，按**新的**状态重新判定。
      const current = await this.tasks.findById(ctx, record.task_id);
      if (current === null) {
        throw new PlatformError(ERROR_CODES.TASK_NOT_FOUND, "任务不存在", {
          task_id: record.task_id,
        });
      }
      const retry = decideCancel(current.status);
      if (retry.kind === "reject") {
        throw taskCanceledError(current.task_id, current.status);
      }
      if (retry.kind === "idempotent") {
        return { project_id: loaded.project_id, task: toTaskView(current) };
      }
      return {
        project_id: loaded.project_id,
        task: toTaskView({ ...current, status: "canceled", finished_at: now }),
      };
    }

    // RQ-19：任务进入终态 → 释放 D4 的在途额度。
    await this.counters.decrementGauge(
      `tenant:${ctx.tenant_id}:project:${loaded.project_id}:inflight_tasks`,
    );

    // §6 第 3 步：向智能体投递取消。失败**只告警不阻断**。
    const delivered = await this.cancellation.cancel(ctx, record.task_id);
    if (!delivered) {
      await this.tasks.transition(ctx, record.task_id, ["canceled"], { cancel_failed: true });
    }

    const updated = await this.tasks.findById(ctx, record.task_id);
    return {
      project_id: loaded.project_id,
      task: toTaskView(updated ?? { ...record, status: "canceled", finished_at: now }),
    };
  }
}

/** 任务记录 → 对外视图。 */
export function toTaskView(task: TaskRecord): TaskView {
  return {
    task_id: task.task_id,
    status: task.status,
    progress: task.progress,
    result: task.result,
    error_code: task.error_code,
    error_message: task.error_message,
    created_at: task.created_at,
    updated_at: task.updated_at,
    finished_at: task.finished_at,
  };
}

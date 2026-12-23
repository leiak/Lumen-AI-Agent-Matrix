/**
 * 异步任务（`tasks`）的**持久化端口** + 结果外置存储端口。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `tasks` 表；
 *   - `docs/contracts/stream-async.md` §6（取消传导）、§7（24h 上限）、
 *     §8（结果 > 256KB 外置）、§9（任务状态机）、§9.2（查询失败语义）；
 *   - `docs/domain/state-machines.md` §8；
 *   - `docs/conflict-ledger.md` C-56（结果外置）、C-42（取消传导）。
 *
 * ## 任务状态迁移必须**乐观锁**
 *
 * `transition` 只在"当前状态仍是我读到的那一个"时才写入。
 * 没有乐观锁时，取消与自然完成会互相覆盖：取消把 `running` 写成 `canceled`，
 * 同时执行器把 `running` 写成 `succeeded`，最终状态取决于写入顺序——
 * 而契约要求 `canceled` 之后**不能再变**（§9.1：终态不可转出）。
 *
 * ## 结果外置是**仓储层之外**的一件事
 *
 * `tasks.result` 是 JSONB，超 256KB 时存 `{"__ref":"s3://..."}`（C-56）。
 * 对象存储的读写走独立端口：写失败要报 `50009 STORAGE_ERROR`，
 * 且**不能**把结果留在 `tasks.result` 里（那会让 `tasks.result` 变成半截数据）。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { TaskStatus } from "../../domain/runtime/task-lifecycle";

/** 一条任务记录。 */
export interface TaskRecord {
  readonly task_id: string;
  readonly tenant_id: string;
  /** 关联的调用记录（C-22：`tasks` 补 `tenant_id`）。 */
  readonly call_id: string | undefined;
  readonly project_id: string;
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly version_id: string;
  readonly capability: string;
  /** 提交者（`ctx.subject`）。 */
  readonly caller_id: string;
  readonly status: TaskStatus;
  readonly progress: number;
  /** 结果（> 256KB 时是 `{"__ref":"s3://..."}`）。 */
  readonly result: Record<string, unknown> | null;
  readonly error_code: number | undefined;
  readonly error_message: string | undefined;
  /** 取消投递失败标记（§6.2：只告警不阻断）。 */
  readonly cancel_failed: boolean;
  readonly trace_id: string;
  readonly request_id: string;
  /** 受理时的请求体（执行器要用它重放调用）。 */
  readonly request_payload: Record<string, unknown>;
  readonly created_at: string;
  readonly updated_at: string;
  readonly finished_at: string | undefined;
}

/** 任务状态迁移的补丁。 */
export interface TaskTransitionPatch {
  readonly status?: TaskStatus;
  readonly progress?: number;
  readonly result?: Record<string, unknown> | null;
  readonly error_code?: number;
  readonly error_message?: string;
  readonly cancel_failed?: boolean;
  readonly finished_at?: string;
  /** 最后更新时间（ISO 8601）。 */
  readonly updated_at?: string;
  /** 执行时回填的调用记录 ID（受理时还没有调用记录）。 */
  readonly call_id?: string;
}

/** 任务归属（AI-02：C 类路径需要反查 `project_id`）。 */
export interface TaskScope {
  readonly task_id: string;
  readonly project_id: string;
  readonly tenant_id: string;
}

/** 任务的持久化端口。 */
export interface TaskRepository {
  /** 受理一个异步任务（写入 `pending` 行）。 */
  create(ctx: RequestContext, task: TaskRecord): Promise<void>;

  /** 按 `task_id` 取任务（租户内）；不存在返回 `null`。 */
  findById(ctx: RequestContext, taskId: string): Promise<TaskRecord | null>;

  /**
   * 列出本租户的 `pending` 任务（**执行器用**）。
   *
   * 只取 `pending`——`running` 的任务已经有执行器在跑了，`succeeded` /
   * `failed` / `timeout` / `canceled` 是终态（§9.1：终态不可转出）。
   *
   * 实现必须带 `tenant_id` 条件（ES-56）并按 `created_at` **升序**排——
   * 先受理的任务先执行，否则一个积压的租户会把新任务永远压在后头。
   */
  listPending(ctx: RequestContext, options: { readonly limit: number }): Promise<TaskRecord[]>;

  /**
   * 状态迁移（**乐观锁**）。
   *
   * @param from 期望的当前状态；当前状态与之不符时**不写入**。
   * @returns `true` = 迁移成功；`false` = 乐观锁未命中（说明状态已被别人改掉）。
   */
  transition(
    ctx: RequestContext,
    taskId: string,
    from: readonly TaskStatus[],
    patch: TaskTransitionPatch,
  ): Promise<boolean>;
}

/**
 * 任务归属反查端口（AI-02）。
 *
 * C 类路径（`/v1/tasks/{task_id}`）不带 `project_id`，服务端必须**反查**资源归属
 * 再做权限校验——归属校验失败返回 `403 40001`，**不得**因为"找不到"就返回 404。
 */
export interface TaskScopeResolver {
  /** 反查任务归属；任务不存在或不属于本租户返回 `null`。 */
  resolveScope(ctx: RequestContext, taskId: string): Promise<TaskScope | null>;
}

/** 对象存储端口（结果外置，C-56）。 */
export interface TaskResultStore {
  /**
   * 写入结果对象。
   *
   * @returns 可放进 `tasks.result` 的引用（`{"__ref":"s3://..."}`）。
   * @throws PlatformError `50009 STORAGE_ERROR`——读写失败。
   */
  put(
    ctx: RequestContext,
    input: { readonly project_id: string; readonly task_id: string; readonly payload: unknown },
  ): Promise<Record<string, unknown>>;
}

/**
 * 任务投递端口。
 *
 * 受理（`POST .../invoke` 带 `options.async`）**不阻塞**调用方：落库 + 投递
 * 之后立刻返回 `TaskAccepted`。真正的工作在执行器里做。
 *
 * 投递本身**不允许抛错**——投递失败必须让任务停在 `pending`，由 24 小时上限
 * 兜底（I-14），而不是把一次已经受理的请求变成 5xx。
 */
export interface TaskDispatcher {
  /** 投递任务执行（**不阻塞**调用方，也不抛错）。 */
  dispatch(ctx: RequestContext, taskId: string): Promise<void>;
}

/**
 * 任务取消投递端口（C-42）。
 *
 * 取消要传导到智能体（经 Adapter 调 `cancelTask`），但**传导失败只告警、
 * 不阻断**：平台侧的任务状态照样置 `canceled`，并把 `cancel_failed` 置 `true`
 * （§6.2）。智能体侧继续跑完，不回滚平台状态。
 */
export interface TaskCancellationDispatcher {
  /** 通知上游取消；失败时**不抛错**，由调用方记录 `cancel_failed`。 */
  cancel(ctx: RequestContext, taskId: string): Promise<boolean>;
}

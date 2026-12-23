/**
 * 异步任务的端点与类型。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `getTask` / `cancelTask` 与 `Task` schema，
 * 以及 `docs/platform/console-views.md` §8（V-06 异步任务）。
 *
 * ## 两条路径都是 C 类路径：路径里**不带** `project_id`
 *
 * 调用方手里只有 `task_id`，归属项目由服务端**反查**后再做权限校验
 * （冲突台账 C-32 / AI-02）。前端因此**不能**自造
 * `/v1/projects/{id}/tasks/{task_id}` —— 那个端点在契约里不存在，
 * 调它只会拿到 404。
 *
 * ## 可选字段为什么是 `?`
 *
 * 与 `api/calls.ts` 同理：后端对"未定义的字段"是**整个键不出现**，
 * 不是出现一个 `null`。所以前端用"键是否存在"判断缺失，
 * **不能**用 `?? 默认值`——那会把"没有这个数据"和"数据是空"混成一谈（CV-06）。
 */
import type { ApiClient } from "./client";

/**
 * 任务状态（openapi `Task.status` 的闭集）。
 *
 * 注意 `pending` **不是** `queued`——受理态在契约里的名字是 `pending`
 * （`TaskAccepted.status` 与 `Task.status` 都用它）。
 */
export type TaskStatus = "pending" | "running" | "succeeded" | "failed" | "canceled" | "timeout";

/**
 * 终态集合：这四种状态不可再转出。
 *
 * 与后端 `apps/api/src/domain/runtime/task-lifecycle.ts` 的
 * `TERMINAL_TASK_STATUSES` 一一对应。前端只用它判断"要不要继续等"，
 * **不**用它判断业务语义（CV-01）。
 */
export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = [
  "succeeded",
  "failed",
  "canceled",
  "timeout",
];

/** 状态是否已是终态。 */
export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.includes(status);
}

export interface Task {
  readonly task_id: string;
  readonly status: TaskStatus;
  /** 0~100 整数；仅 `running` 时有意义。 */
  readonly progress: number;
  /**
   * 结果。**自由形状**（CV-03）。
   *
   * 超过 256KB 时后端置为 `{"__ref": "s3://..."}`（C-56 / CV-22），
   * 前端渲染成"结果已外置"链接，**不**把它当普通字段展开。
   */
  readonly result?: Record<string, unknown> | null;
  /** 错误码，关联码表；与 `error_message` 分列（CV-20）。 */
  readonly error_code?: number;
  readonly error_message?: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly finished_at?: string;
}

/**
 * 取任务详情。
 *
 * 路径里**没有** `project_id`（C 类路径，见本文件头）。
 */
export async function getTask(
  client: ApiClient,
  taskId: string,
  signal?: AbortSignal,
): Promise<Task> {
  return client.request<Task>(`/v1/tasks/${taskId}`, { signal });
}

/**
 * 取消任务。
 *
 * 语义（`docs/contracts/stream-async.md` §6.1 / I-15）：
 * - `pending` / `running` → 取消成功，返回 `status=canceled`；
 * - 已 `canceled` → **幂等成功**（同样 200）；
 * - `succeeded` / `failed` / `timeout` → HTTP 409 `30011 TASK_CANCELED`。
 *
 * 动作可用性由**服务端**裁决，前端**不预判**（console-views §4.2 / CV-01）。
 */
export async function cancelTask(
  client: ApiClient,
  taskId: string,
  signal?: AbortSignal,
): Promise<Task> {
  return client.request<Task>(`/v1/tasks/${taskId}/cancel`, { method: "POST", signal });
}

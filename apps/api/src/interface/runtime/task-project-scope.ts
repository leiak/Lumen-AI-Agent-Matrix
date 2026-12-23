/**
 * 任务归属反查器 —— 把应用层的 `TaskScopeResolver` 适配成接口层的
 * `ProjectScopeResolver`（C 类路径的归属解析机制，见 `../http/project-scope.ts`）。
 *
 * 契约依据：`docs/contracts/api-index.md` AI-02。
 *
 * ## 为什么"不存在"是 404 而不是 403
 *
 * 反查查不到 = 这条任务**在本租户视野里不存在**（要么真的没有，
 * 要么属于别的租户——两者对调用方是同一件事：与你无关）。
 * 所以返回 `30012 TASK_NOT_FOUND`（404）。
 *
 * 反查到了、但调用方在归属项目里没有角色 → `403 40001 PROJECT_FORBIDDEN`，
 * 由 `AuthorizationService.authorize` 判定（它在反查**之后**才跑）。
 *
 * 把这两种情况混成一种，就等于用 404 掩盖越权探测——调用方无法区分
 * "任务不存在"与"任务存在但我无权"，也就无法判断该不该换项目重试。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { TaskScopeResolver } from "../../application/runtime/task.repository";
import type { ProjectScopeResolver } from "../http/project-scope";

/** 任务归属反查器。 */
export class TaskProjectScopeResolver implements ProjectScopeResolver {
  constructor(private readonly scopes: TaskScopeResolver) {}

  /**
   * 反查任务归属项目。
   *
   * @throws PlatformError `10001`（路径里没有 `task_id`）/ `30012`（任务不存在）。
   */
  async resolve(
    ctx: RequestContext,
    params: Readonly<Record<string, string | undefined>>,
  ): Promise<string> {
    const taskId = params["task_id"];
    if (taskId === undefined || taskId.length === 0) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "缺少 task_id", {
        field: "task_id",
        reason: "路径参数缺失",
      });
    }

    const scope = await this.scopes.resolveScope(ctx, taskId);
    if (scope === null) {
      throw new PlatformError(ERROR_CODES.TASK_NOT_FOUND, "任务不存在", { task_id: taskId });
    }
    return scope.project_id;
  }
}

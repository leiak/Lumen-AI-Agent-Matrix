/**
 * 异步任务端点（C 类路径）：查询与取消。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `getTask` / `cancelTask`；
 *   - `docs/contracts/api-index.md` AI-02（C 类路径反查 `project_id`）、
 *     AI-21（任务失败也返回 HTTP 200）；
 *   - `docs/contracts/stream-async.md` §6.1（取消幂等）、§6.2（取消失败只告警）、
 *     §9.2（查询永远 200）、§9.3（取消冲突 `30011` → 409）。
 *
 * ## 路径里为什么没有 `project_id`
 *
 * 任务 id 是**全局资源标识**（`tsk_…`），调用方拿到的就是这一个 id，
 * 不需要先知道它属于哪个项目。所以路径保持短形式（C-32），
 * 由服务端反查归属（`@ResolveProjectScope("task")`）。
 *
 * ## 查询失败 ≠ HTTP 失败
 *
 * 任务**执行失败**时 `GET` 依然返回 HTTP 200：失败信息在
 * `data.status` / `data.error_code` 里（AI-21 / I-17）。
 * 只有"资源不存在"（404）和"没权限"（403）才是 HTTP 层的失败。
 */

import { Controller, Get, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import { successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  CancelTaskUseCase,
  GetTaskUseCase,
  type TaskView,
} from "../../application/runtime/task.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";
import { ResolveProjectScope } from "../http/project-scope";

@Controller("v1/tasks")
export class TaskController {
  constructor(
    private readonly getUseCase: GetTaskUseCase,
    private readonly cancelUseCase: CancelTaskUseCase,
  ) {}

  /**
   * 查询任务（`GET /v1/tasks/{task_id}`）。
   *
   * 权限点 `task:read`；项目作用域由 `@ResolveProjectScope("task")` 反查。
   */
  @Get(":task_id")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("task:read")
  @ResolveProjectScope("task")
  async getTask(
    @Ctx() ctx: RequestContext,
    @Param("task_id") taskId: string,
  ): Promise<Envelope<TaskView>> {
    const outcome = await this.getUseCase.execute({ task_id: taskId }, ctx);
    return successEnvelope<TaskView>(outcome.task, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /**
   * 取消任务（`POST /v1/tasks/{task_id}/cancel`）。
   *
   * 权限点 `task:cancel`；任务已终结 → `30011`（409）；已取消 → 幂等成功。
   */
  @Post(":task_id/cancel")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("task:cancel")
  @ResolveProjectScope("task")
  async cancelTask(
    @Ctx() ctx: RequestContext,
    @Param("task_id") taskId: string,
  ): Promise<Envelope<TaskView>> {
    const outcome = await this.cancelUseCase.execute({ task_id: taskId }, ctx);
    return successEnvelope<TaskView>(outcome.task, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }
}

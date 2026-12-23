/**
 * 人工下线 / 重新上线端点。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `offlineAgent` / `onlineAgent`、
 * `docs/contracts/api-index.md` §8（端点矩阵）、`docs/contracts/health-heartbeat.md` §2.5、
 * `docs/security/roles-permissions.md` §2.2（`agent:offline` / `agent:online`）。
 *
 * ## 端点契约速览
 *
 * | operationId   | 路径                                                        | 允许主体 | 权限点        |
 * | ------------- | ----------------------------------------------------------- | -------- | ------------- |
 * | `offlineAgent`| `POST /v1/projects/{project_id}/agents/{agent_id}/offline`   | `user`   | `agent:offline` |
 * | `onlineAgent` | `POST /v1/projects/{project_id}/agents/{agent_id}/online`    | `user`   | `agent:online`  |
 *
 * ## 与期望态迁移是两件事
 *
 * `enableDeployment` / `disableDeployment` 改的是**期望态**；
 * 这两个端点改的是**观测态上的人工下线标记**（`manually_offlined`，状态位）。
 * 两者**互不影响**：人工下线不会让期望态变 `disabled`，
 * 期望态是 `disabled` 时人工下线也没有意义（观测态已经冻结在 `unknown`，规则 -2 / C-92）。
 *
 * ## 重新上线**不会**立刻变健康
 *
 * 它只清除标记；观测态由**下一轮** Health Evaluator（10s 周期）按证据重算。
 * 心跳不新鲜时仍然是 `unreachable`（I-5）。
 */

import { Controller, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import { successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { AssertAgentInProjectUseCase } from "../../application/health/assert-agent-in-project.usecase";
import type { ManualVisibilityResult } from "../../application/health/manual-offline.usecase";
import {
  ManualOfflineUseCase,
  ManualOnlineUseCase,
} from "../../application/health/manual-offline.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";

@Controller("v1/projects/:project_id/agents/:agent_id")
export class AgentVisibilityController {
  constructor(
    private readonly assertAgentInProject: AssertAgentInProjectUseCase,
    private readonly offlineUseCase: ManualOfflineUseCase,
    private readonly onlineUseCase: ManualOnlineUseCase,
  ) {}

  /**
   * 人工下线（置位 `manually_offlined`）。
   *
   * **期望态不变**；观测态由裁决器重算（规则 -1 → `unreachable`）。
   * 幂等：标记已置位 → `changed = false`，**不写库、不写审计**（I-19）。
   */
  @Post("offline")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:offline")
  async offline(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
  ): Promise<Envelope<ManualVisibilityResult>> {
    await this.assertAgentInProject.execute({ agent_id: agentId }, ctx);

    const result = await this.offlineUseCase.execute({ agent_id: agentId }, ctx);

    return successEnvelope<ManualVisibilityResult>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /**
   * 重新上线（清除 `manually_offlined`）。
   *
   * 清除标记**不会**让观测态立刻变健康——由下一轮裁决按证据重算。
   */
  @Post("online")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:online")
  async online(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
  ): Promise<Envelope<ManualVisibilityResult>> {
    await this.assertAgentInProject.execute({ agent_id: agentId }, ctx);

    const result = await this.onlineUseCase.execute({ agent_id: agentId }, ctx);

    return successEnvelope<ManualVisibilityResult>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }
}

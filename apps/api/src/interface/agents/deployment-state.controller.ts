/**
 * 部署期望态迁移端点（启用 / 禁用）。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `enableDeployment` / `disableDeployment`、
 * `docs/contracts/api-index.md` §8（端点矩阵）、
 * `docs/domain/state-machines.md` §2（期望态状态机）、
 * `docs/domain/lifecycle-and-drift.md` §4.3（摘流）。
 *
 * ## 端点契约速览
 *
 * | operationId        | 路径                                                                          | 权限点         |
 * | ------------------ | ----------------------------------------------------------------------------- | -------------- |
 * | `enableDeployment` | `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/enable`  | `agent:enable`  |
 * | `disableDeployment`| `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/disable` | `agent:disable` |
 *
 * 两个端点都只接受 `user` 主体（api-index §8 矩阵的"认证主体"列）。
 *
 * ## 为什么路径上带 `deployment_id`
 *
 * 期望态是**部署**的属性，不是智能体的属性：`agent_deployments` 的唯一键含
 * `(environment_id, version_id)`，灰度期同一智能体在同一环境下同时存在多条部署。
 * 若把"禁用"挂在智能体粒度，灰度收敛（LF-08：单一版本 weight=100，其余 disabled）
 * 永远做不到——停旧版本会把新版本一起停掉。
 *
 * ## 本端点**不改可变参数**
 *
 * 灰度权重 / 展示名 / 部署层配置走 `updateDeployment`（`PATCH .../deployments/{deployment_id}`）；
 * 这里只做期望态迁移。两者分开的理由见 `docs/domain/lifecycle-and-drift.md` §4.3：
 * 契约把"调参数"与"改期望态"分给了两个端点，在任一端强制另一个的不变量
 * 都会制造顺序耦合。
 *
 * ## 无请求体
 *
 * 期望态迁移没有可变参数，所以本端点不接受请求体（openapi 里也没有 `requestBody`）。
 * 幂等语义：目标态已经达成时返回 200 且 `data.changed = false`，**不写库、不写审计**。
 */

import { Controller, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import { successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { DeploymentStateResult } from "../../application/lifecycle/deployment-state.usecase";
import {
  DisableDeploymentUseCase,
  EnableDeploymentUseCase,
} from "../../application/lifecycle/deployment-state.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";

/** 期望态迁移端点的响应 `data`。 */
export interface DeploymentStatePayload {
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly version_id: string;
  /** 迁移后的期望态（`enabled` / `disabled`）。 */
  readonly status: string;
  /** true = 本次真的发生了状态变更；false = 幂等命中（状态未变）。 */
  readonly changed: boolean;
}

/** 用例结果 → 响应 `data`。 */
function toPayload(result: DeploymentStateResult): DeploymentStatePayload {
  return {
    deployment_id: result.deployment_id,
    agent_id: result.agent_id,
    version_id: result.version_id,
    status: result.status,
    changed: result.changed,
  };
}

@Controller("v1/projects/:project_id/agents/:agent_id/deployments")
export class DeploymentStateController {
  constructor(
    private readonly enableUseCase: EnableDeploymentUseCase,
    private readonly disableUseCase: DisableDeploymentUseCase,
  ) {}

  /** 启用部署（期望态 → `enabled`）。 */
  @Post(":deployment_id/enable")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:enable")
  async enable(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Param("deployment_id") deploymentId: string,
  ): Promise<Envelope<DeploymentStatePayload>> {
    const result = await this.enableUseCase.execute(
      { agent_id: agentId, deployment_id: deploymentId },
      ctx,
    );

    return successEnvelope<DeploymentStatePayload>(toPayload(result), {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /** 禁用部署（期望态 → `disabled`；禁用后调用返回 `20014 AGENT_DISABLED`）。 */
  @Post(":deployment_id/disable")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:disable")
  async disable(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Param("deployment_id") deploymentId: string,
  ): Promise<Envelope<DeploymentStatePayload>> {
    const result = await this.disableUseCase.execute(
      { agent_id: agentId, deployment_id: deploymentId },
      ctx,
    );

    return successEnvelope<DeploymentStatePayload>(toPayload(result), {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }
}

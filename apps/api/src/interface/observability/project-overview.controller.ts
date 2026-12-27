/**
 * 项目概览端点（观测读侧）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `getProjectOverview`
 *     （`GET /v1/projects/{project_id}/overview`，**没有查询参数**）；
 *   - `docs/contracts/api-index.md` §4 第 47 行（权限点 `project:overview_read`）；
 *   - `docs/platform/console-views.md` §3（V-01 项目概览页；CV-06 / CV-08）；
 *   - `docs/conflict-ledger.md` C-143（概览口径的裁决）。
 *
 * ## 为什么概览**没有**查询参数
 *
 * 概览页的九张指标卡共用**一个**统计窗口（UTC 自然日）。
 * 一旦开放「自定义时间范围」，就会出现「今日调用数」配「上周成功率」这种
 * 自相矛盾的画面，而且页面得再长出一组口径说明。
 * 需要按时间范围看指标，走的是 SLO / 指标读侧端点。
 *
 * ## 为什么这一层几乎什么都不做
 *
 * 概览是**纯读**：没有入参、没有副作用、没有幂等键、没有审计。
 * 口径全在用例层（`GetProjectOverviewUseCase`），这里只负责包络与状态码。
 */

import { Controller, Get, UseGuards } from "@nestjs/common";
import { successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { ProjectOverviewView } from "../../application/observability/project-overview.usecase";
import { GetProjectOverviewUseCase } from "../../application/observability/project-overview.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";

@Controller("v1/projects/:project_id/overview")
export class ProjectOverviewController {
  constructor(private readonly overview: GetProjectOverviewUseCase) {}

  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("project:overview_read")
  async getProjectOverview(@Ctx() ctx: RequestContext): Promise<Envelope<ProjectOverviewView>> {
    const overview = await this.overview.execute(ctx);

    return successEnvelope<ProjectOverviewView>(overview, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }
}

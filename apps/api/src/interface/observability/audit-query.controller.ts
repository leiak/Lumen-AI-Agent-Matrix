/**
 * 审计事件查询端点（观测读侧）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `listAuditEvents` 与 `AuditEvent` schema；
 *   - `docs/contracts/api-index.md` §8 矩阵第 54 行；
 *   - `docs/platform/audit-events.md` §6（事件字段）；
 *   - `docs/security/roles-permissions.md` §8 矩阵第 54 行（`audit:read`，
 *     仅 owner / admin / operator 可见）。
 *
 * ## 端点契约速览
 *
 * | operationId       | 路径                                                | 权限点      |
 * | ----------------- | --------------------------------------------------- | ----------- |
 * | `listAuditEvents` | `GET /v1/projects/{project_id}/audit-events`         | `audit:read` |
 *
 * ## 为什么审计列表是"项目级"而不是"租户级"
 *
 * `audit_events.project_id` 允许为 `NULL`——那是**租户级**事件
 * （跨项目的系统动作）。本端点是**项目**作用域的，只返回
 * `project_id = ctx.project_id` 的事件；租户级事件不在这里出现。
 *
 * 要看租户级事件需要另开端点（当前没有），而不是在这里把两种混在一起——
 * 混在一起会让"这个项目发生过什么"这个问题失去答案。
 *
 * ## 权限由 RBAC 兜住，不在接口层判断
 *
 * `audit:read` 只授予 owner / admin / operator。判定发生在
 * `PermissionGuard` 里、业务代码之前；这里不重复判断角色。
 */

import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  ListAuditEventsUseCase,
  type ListAuditEventsResult,
} from "../../application/observability/audit-query.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import {
  optionalStringValue,
  parseIsoTimestamp,
  parsePositiveInt,
  rejectUnknownKeys,
} from "../http/query";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";

/** 分页默认值与上限（C-17）。 */
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 200;

/** 列表端点允许的查询参数（其余一律拒）。 */
const LIST_QUERY_KEYS: readonly string[] = [
  "action",
  "actor_id",
  "resource_type",
  "resource_id",
  "range_start",
  "range_end",
  "page",
  "page_size",
];

@Controller("v1/projects/:project_id/audit-events")
export class AuditQueryController {
  constructor(private readonly listUseCase: ListAuditEventsUseCase) {}

  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("audit:read")
  async list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<ListAuditEventsResult>> {
    rejectUnknownKeys(query, LIST_QUERY_KEYS, "未知查询参数");

    const page = parsePositiveInt(query["page"], "page", DEFAULT_PAGE);
    const pageSize = parsePositiveInt(
      query["page_size"],
      "page_size",
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE,
    );

    const result = await this.listUseCase.execute(
      {
        filters: {
          action: optionalStringValue(query["action"], "action"),
          actor_id: optionalStringValue(query["actor_id"], "actor_id"),
          resource_type: optionalStringValue(query["resource_type"], "resource_type"),
          resource_id: optionalStringValue(query["resource_id"], "resource_id"),
          range_start: parseIsoTimestamp(query["range_start"], "range_start"),
          range_end: parseIsoTimestamp(query["range_end"], "range_end"),
        },
        page,
        page_size: pageSize,
      },
      ctx,
    );

    return successEnvelope<ListAuditEventsResult>(
      {
        items: result.items,
        page: result.page,
        page_size: result.page_size,
        total: result.total,
        has_next: result.has_next,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }
}

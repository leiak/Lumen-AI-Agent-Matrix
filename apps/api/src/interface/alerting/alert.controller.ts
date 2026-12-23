/**
 * 告警实例端点（接口层）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `listAlerts` / `ackAlert` 与 `Alert` schema；
 *   - `docs/contracts/api-index.md` AI-02（C 类路径必须反查 `project_id`）；
 *   - `docs/platform/alert-rules.md` R-22（`resolved` 是终态）、R-23（ack 幂等）、
 *     R-25（ack 从告警反查 `project_id`）；
 *   - `docs/security/roles-permissions.md` §8（`alert:read` / `alert:ack`）。
 *
 * ## 端点契约速览
 *
 * | operationId  | 路径                                | 权限点     | 路径类别 |
 * | ------------ | ----------------------------------- | ---------- | -------- |
 * | `listAlerts` | `GET  /v1/projects/{project_id}/alerts` | `alert:read` | B 类 |
 * | `ackAlert`   | `POST /v1/alerts/{alert_id}/ack`     | `alert:ack`  | C 类 |
 *
 * ## 为什么这两个端点在两个控制器里
 *
 * 它们的**路径前缀不同**：列表是项目作用域的（`/v1/projects/{project_id}/alerts`），
 * ack 是全局短路径（`/v1/alerts/{alert_id}/ack`）——因为一条告警要能从**任意入口**
 * （告警中心、通知邮件里的链接、调用链页）被确认，路径里带 `project_id`
 * 会让那些入口都得先知道项目 id。
 *
 * 代价是 ack 必须**反查**归属项目（R-25 / AI-02）。反查发生在 **Guard** 里、
 * 鉴权**之前**——否则就变成"先放行、再发现越权"。
 */

import { Controller, Get, HttpCode, Param, Post, Query, UseGuards } from "@nestjs/common";
import { successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AlertView } from "../../application/alerting/alert.usecase";
import { AckAlertUseCase, ListAlertsUseCase } from "../../application/alerting/alert.usecase";
import { ALERT_SEVERITIES, ALERT_STATUSES } from "../../domain/alerting/alert-metric";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { ResolveProjectScope } from "../http/project-scope";
import {
  optionalStringValue,
  parseEnumValue,
  parsePositiveInt,
  rejectUnknownKeys,
} from "../http/query";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";
import { ALERT_SCOPE_TOKEN } from "./alert-scope-registration";

/** 分页默认值与上限（C-17）。 */
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 200;

/** 列表端点允许的查询参数（其余一律拒）。 */
const LIST_QUERY_KEYS: readonly string[] = ["status", "severity", "target_id", "page", "page_size"];

/** 告警列表的 `data`。 */
export interface AlertListPayload {
  readonly items: readonly AlertView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 项目作用域的告警实例列表（B 类路径）。 */
@Controller("v1/projects/:project_id/alerts")
export class AlertListController {
  constructor(private readonly listUseCase: ListAlertsUseCase) {}

  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("alert:read")
  async list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<AlertListPayload>> {
    rejectUnknownKeys(query, LIST_QUERY_KEYS, "未知查询参数");

    const status = parseEnumValue(query["status"], "status", ALERT_STATUSES);
    const severity = parseEnumValue(query["severity"], "severity", ALERT_SEVERITIES);
    const targetId = optionalStringValue(query["target_id"], "target_id");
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
          ...(status === undefined ? {} : { status }),
          ...(severity === undefined ? {} : { severity }),
          ...(targetId === undefined ? {} : { target_id: targetId }),
        },
        page,
        page_size: pageSize,
      },
      ctx,
    );

    return successEnvelope<AlertListPayload>(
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

/**
 * 确认告警（C 类路径）。
 *
 * `@ResolveProjectScope("alert")` 让 `AuthGuard` 在鉴权**之前**反查归属项目——
 * 没有这一步，`ctx.project_id` 就是空的，RBAC 拿不到项目维度，
 * 端点要么放行所有人、要么拒绝所有人。
 */
@Controller("v1/alerts")
export class AlertAckController {
  constructor(private readonly ackUseCase: AckAlertUseCase) {}

  @Post(":alert_id/ack")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("alert:ack")
  @ResolveProjectScope(ALERT_SCOPE_TOKEN)
  async ack(
    @Ctx() ctx: RequestContext,
    @Param("alert_id") alertId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<AlertView>> {
    rejectUnknownKeys(query, [], "未知查询参数");

    const result = await this.ackUseCase.execute({ alert_id: alertId }, ctx);

    return successEnvelope<AlertView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }
}

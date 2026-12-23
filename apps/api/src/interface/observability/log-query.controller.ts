/**
 * 智能体日志端点（接口层）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `getAgentLogs`
 *     （`GET /v1/projects/{project_id}/agents/{agent_id}/logs`）；
 *   - `docs/contracts/api-index.md` §8 矩阵第 43 行
 *     （主体 User、权限点 `agent:log_read`、分页：是）；
 *   - `docs/platform/observability.md` §8（O-24 / O-27 / O-29）；
 *   - `docs/security/roles-permissions.md` §6（`agent:log_read` 的角色矩阵）；
 *   - CT-31（入参校验在 Controller 层）。
 *
 * ## 这一层只做三件事
 *
 *   ① **解析与校验入参**（CT-31）：级别闭集、时间戳必填且合法、页码与页大小
 *      越界、未知参数——**全部**在用例被调用**之前**拒掉；
 *   ② **把用例结果映射成契约形状**（分页体 `items` / `page` / `page_size` /
 *      `total` / `has_next`）；
 *   ③ **决定 HTTP 状态码**（成功 200，校验失败 400，权限不足 403）。
 *
 * 租户隔离、LogQL 生成、脱敏**不在这一层**——它们在用例层。
 *
 * ## 本控制器**不接受** `tenant_id` / `project_id` 查询参数
 *
 * 未知参数一律拒（`rejectUnknownKeys`），所以调用方**没有**任何办法把查询
 * 指到别的租户去。作用域**只能**来自 `ctx`——这正是 C-10 / O-24 的
 * "强制注入"在 HTTP 表面上的落地形态。
 */

import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import { successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  GetAgentLogsUseCase,
  type LogEntryView,
} from "../../application/observability/log-query.usecase";
import { LOG_LEVELS, type LogLevel } from "../../domain/observability/log-catalog";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import {
  optionalStringValue,
  parseEnumValue,
  parsePositiveInt,
  rejectUnknownKeys,
  requireIsoTimestamp,
} from "../http/query";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";

/** 页码缺省值（C-17：page 从 1 起）。 */
const DEFAULT_PAGE = 1;

/** 页大小缺省值（C-17：默认 20）。 */
const DEFAULT_PAGE_SIZE = 20;

/** 页大小上限（C-17：上限 200）。 */
const MAX_PAGE_SIZE = 200;

/** 端点允许的查询参数（其余一律拒——含 `tenant_id`）。 */
const LOG_QUERY_KEYS: readonly string[] = [
  "level",
  "trace_id",
  "range_start",
  "range_end",
  "page",
  "page_size",
];

/** 响应载荷（分页体）。 */
interface LogQueryPayload {
  readonly items: readonly LogEntryView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

@Controller("v1/projects/:project_id/agents/:agent_id")
export class AgentLogController {
  constructor(private readonly getLogs: GetAgentLogsUseCase) {}

  /**
   * 读取某个智能体的日志。
   *
   * 级别是**闭集**（4 个）：闭集外的取值在**这里**就被拒，不给"近似匹配"
   * 留口子——`fatal` 必须失败，而不是悄悄落到 `error` 上。
   *
   * 时间范围**必填**：时间范围的"默认值"只能是猜，猜错就是查到了
   * 调用方以为之外的那段时间（与 `getAgentMetrics` 同一纪律）。
   */
  @Get("logs")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:log_read")
  async getAgentLogs(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<LogQueryPayload>> {
    rejectUnknownKeys(query, LOG_QUERY_KEYS, "未知查询参数");

    const level = parseEnumValue<LogLevel>(query["level"], "level", LOG_LEVELS);
    const traceId = optionalStringValue(query["trace_id"], "trace_id");
    const rangeStart = requireIsoTimestamp(query["range_start"], "range_start");
    const rangeEnd = requireIsoTimestamp(query["range_end"], "range_end");
    const page = parsePositiveInt(query["page"], "page", DEFAULT_PAGE);
    const pageSize = parsePositiveInt(
      query["page_size"],
      "page_size",
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE,
    );

    const result = await this.getLogs.execute(
      {
        agent_id: agentId,
        range_start: rangeStart,
        range_end: rangeEnd,
        page,
        page_size: pageSize,
        level,
        trace_id: traceId,
      },
      ctx,
    );

    return successEnvelope<LogQueryPayload>(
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

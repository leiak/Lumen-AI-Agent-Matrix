/**
 * 调用查询端点（观测读侧）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `listCalls` / `getCallTrace`；
 *   - `docs/contracts/api-index.md` §8 矩阵第 44 / 45 行；
 *   - `docs/security/roles-permissions.md` §5.1 Step 4（数据范围过滤）；
 *   - `docs/platform/console-views.md` §6（调用流水页列定义与筛选）。
 *
 * ## 端点契约速览
 *
 * | operationId   | 路径                                             | 权限点          |
 * | ------------- | ------------------------------------------------ | --------------- |
 * | `listCalls`   | `GET /v1/projects/{project_id}/calls`            | `call:read`     |
 * | `getCallTrace`| `GET /v1/calls/{trace_id}`                       | `call:trace_read` |
 *
 * ## 为什么两个端点分成两个控制器
 *
 * 路径形态不同：一个是 **B 类**（带 `project_id`），一个是 **C 类**
 * （不带 `project_id`，服务端反查归属——AI-02）。C 类路径必须挂
 * `@ResolveProjectScope`，反查发生在**鉴权之前**，否则就变成"先放行再校验"。
 *
 * ## 这一层只做三件事
 *
 *   ① **解析与校验入参**（CT-31）：枚举值、时间戳、分页范围、未知字段；
 *   ② **把领域对象映射成契约形状**（`CallRecord` / `CallTrace`）；
 *   ③ **决定 HTTP 状态码**（成功 200，校验失败 400，权限不足 403）。
 *
 * 业务判定（谁能看哪些记录）**不在这一层**——它在用例层
 * （RP-06 的数据范围过滤）。
 */

import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import { ERROR_CODES, PlatformError, successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  GetCallTraceUseCase,
  ListCallsUseCase,
  type CallRecordView,
  type CallTraceView,
} from "../../application/observability/call-query.usecase";
import { CALL_KINDS, CALL_OUTCOMES } from "../../application/runtime/call-record.repository";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import {
  optionalStringValue,
  parseEnumValue,
  parseIsoTimestamp,
  parsePositiveInt,
  rejectUnknownKeys,
} from "../http/query";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";
import { ResolveProjectScope } from "../http/project-scope";
import { TRACE_ID_PATTERN } from "./call-trace-project-scope";

/** 分页默认值与上限（C-17：offset 分页，page 从 1 起，page_size 默认 20 上限 200）。 */
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 200;

/** 列表端点允许的查询参数（其余一律拒）。 */
const LIST_QUERY_KEYS: readonly string[] = [
  "agent_id",
  "capability",
  "result",
  "call_kind",
  "range_start",
  "range_end",
  "page",
  "page_size",
];

/** 列表端点的响应载荷。 */
interface CallListPayload {
  readonly items: readonly CallRecordView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

@Controller("v1/projects/:project_id/calls")
export class CallQueryController {
  constructor(private readonly listUseCase: ListCallsUseCase) {}

  /**
   * 调用记录列表。
   *
   * 未知查询参数一律拒（`10001`）：静默忽略会让调用方拿到**未过滤**的
   * 全量结果——"结果多了一倍"比"请求被拒"难查得多。
   */
  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("call:read")
  async list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<CallListPayload>> {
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
          agent_id: optionalStringValue(query["agent_id"], "agent_id"),
          capability: optionalStringValue(query["capability"], "capability"),
          result: parseEnumValue(query["result"], "result", CALL_OUTCOMES),
          call_kind: parseEnumValue(query["call_kind"], "call_kind", CALL_KINDS),
          range_start: parseIsoTimestamp(query["range_start"], "range_start"),
          range_end: parseIsoTimestamp(query["range_end"], "range_end"),
        },
        page,
        page_size: pageSize,
      },
      ctx,
    );

    return successEnvelope<CallListPayload>(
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
 * 调用链详情（C 类路径）。
 *
 * 路径里没有 `project_id`：调用方手里只有 `trace_id`。
 * 归属项目由服务端**反查**（`@ResolveProjectScope("call_trace")`），
 * 反查发生在鉴权**之前**——顺序反了就等于"先放行、再发现越权"。
 */
@Controller("v1/calls")
export class CallTraceController {
  constructor(private readonly traceUseCase: GetCallTraceUseCase) {}

  @Get(":trace_id")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("call:trace_read")
  @ResolveProjectScope("call_trace")
  async getCallTrace(
    @Ctx() ctx: RequestContext,
    @Param("trace_id") traceId: string,
  ): Promise<Envelope<CallTraceView>> {
    if (!TRACE_ID_PATTERN.test(traceId)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "trace_id 格式非法", {
        field: "trace_id",
        reason: "取值必须是 tr_ 前缀 + 26 位 ULID",
      });
    }

    const trace = await this.traceUseCase.execute({ trace_id: traceId }, ctx);

    return successEnvelope<CallTraceView>(trace, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }
}

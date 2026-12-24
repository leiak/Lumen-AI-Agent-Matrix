/**
 * 智能体指标端点（`metric_query` 模块）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `getAgentMetrics`
 *     （`GET /v1/projects/{project_id}/agents/{agent_id}/metrics`）；
 *   - `docs/contracts/api-index.md` §8 矩阵第 42 行
 *     （主体 User、权限点 `agent:metric_read`、不直暴露 Prometheus）；
 *   - `docs/platform/observability.md` §8（O-23 / O-24 / O-25 / O-26 / O-27）；
 *   - `docs/conflict-ledger.md` C-30（对外指标查询强制注入租户过滤）；
 *   - `docs/security/roles-permissions.md` §6（`agent:metric_read` 的角色矩阵）。
 *
 * ## 这一层只做三件事
 *
 *   ① **解析与校验入参**（CT-31）：指标名闭集、时间戳必填且合法、
 *      步长下界、未知参数——**全部**在用例被调用**之前**拒掉；
 *   ② **把用例结果映射成契约形状**（openapi `MetricsResponse`）；
 *   ③ **决定 HTTP 状态码**（成功 200，校验失败 400，权限不足 403）。
 *
 * 租户隔离、表达式生成、后端调用**不在这一层**——它们在用例层。
 *
 * ## 为什么这里**必须**有租户过滤的"另一半"
 *
 * 本控制器**不接受** `tenant_id` / `project_id` 查询参数：
 * 未知参数一律拒（`rejectUnknownKeys`），所以调用方**没有**任何办法
 * 把查询指到别的租户去。作用域**只能**来自 `ctx`——
 * 这正是 C-30 说的"强制注入"在 HTTP 表面上的落地形态。
 */

import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import { successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { MetricSeries } from "@agentvisor/metrics";

import { GetAgentMetricsUseCase } from "../application/observability/metric-query.usecase";
import { PLATFORM_METRICS } from "../domain/observability/metric-catalog";
import { AllowPrincipalTypes, AuthGuard } from "../interface/auth/auth.guard";
import { Ctx } from "../interface/http/ctx.decorator";
import {
  parseBoundedInt,
  rejectUnknownKeys,
  requireEnumValue,
  requireIsoTimestamp,
} from "../interface/http/query";
import { PermissionGuard, RequirePermission } from "../interface/http/permission.guard";

/** 步长下界（openapi `step_sec` 的 `minimum: 10`）。 */
const MIN_STEP_SEC = 10;

/** 步长缺省值（openapi `step_sec` 的 `default: 60`）。 */
const DEFAULT_STEP_SEC = 60;

/** 端点允许的查询参数（其余一律拒——含 `tenant_id`）。 */
const METRIC_QUERY_KEYS: readonly string[] = ["metric", "range_start", "range_end", "step_sec"];

/** 响应载荷（openapi `MetricsResponse`）。 */
interface MetricsPayload {
  readonly series: readonly MetricSeries[];
  readonly step_sec: number;
  readonly range_start: string;
  readonly range_end: string;
}

@Controller("v1/projects/:project_id/agents/:agent_id")
export class AgentMetricController {
  constructor(private readonly getMetrics: GetAgentMetricsUseCase) {}

  /**
   * 读取某个智能体的指标序列。
   *
   * 指标名是**闭集**（8 个）：闭集外的名字在**这里**就被拒，
   * 不给"近似匹配"留口子——`agent_call_total_v2` 必须失败，
   * 而不是悄悄落到 `agent_call_total` 上。
   */
  @Get("metrics")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:metric_read")
  async getAgentMetrics(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<MetricsPayload>> {
    rejectUnknownKeys(query, METRIC_QUERY_KEYS, "未知查询参数");

    const metric = requireEnumValue(query["metric"], "metric", PLATFORM_METRICS);
    const rangeStart = requireIsoTimestamp(query["range_start"], "range_start");
    const rangeEnd = requireIsoTimestamp(query["range_end"], "range_end");
    const stepSec = parseBoundedInt(query["step_sec"], "step_sec", DEFAULT_STEP_SEC, MIN_STEP_SEC);

    const result = await this.getMetrics.execute(
      {
        metric,
        agent_id: agentId,
        range_start: rangeStart,
        range_end: rangeEnd,
        step_sec: stepSec,
      },
      ctx,
    );

    return successEnvelope<MetricsPayload>(
      {
        series: result.series,
        step_sec: result.step_sec,
        range_start: result.range_start,
        range_end: result.range_end,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }
}

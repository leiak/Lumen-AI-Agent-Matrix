/**
 * 指标查询用例（应用层）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `getAgentMetrics`
 *     （`GET /v1/projects/{project_id}/agents/{agent_id}/metrics`）；
 *   - `docs/platform/observability.md` §8（查询与租户隔离 C-30）：
 *     O-24 强制注入租户过滤、O-25 只接受目录内指标名、O-26 时间范围与步长限幅、
 *     O-27 跨租户标签值在结果中被剔除；
 *   - `docs/conflict-ledger.md` C-30（对外指标查询强制注入租户过滤）。
 *
 * ## 隔离为什么是**两段**的（注入 + 剔除）
 *
 * 只注入不够：注入保证的是"我**请求**的是我的数据"，但**后端返回什么**
 * 是后端说了算。只要后端有**任何一条路径**（多租户共用实例、标签匹配写错、
 * 缓存串了）返回了别人的序列，注入就形同虚设——而这类问题在测试里是**绿的**。
 *
 * 所以结果回来之后再剔一遍：
 *   - 标签里的 `tenant_id` / `project_id` 与 `ctx` 不一致 → **整条丢弃**；
 *   - 闭集外的标签（`__name__` / `job` / `instance`）→ 从出参里去掉。
 *
 * 这是"**纵深防御**"：第一段降低出事的概率，第二段让出事也不至于变成数据泄露。
 *
 * ## 边界来自 `ctx`，不是入参（C-10）
 *
 * 命令对象里**没有** `tenant_id` / `project_id`——它们只能来自 `ctx`，
 * 调用方无法把查询指到别的租户或别的项目去。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AgentProjectScopeRepository } from "../health/agent-project-scope.repository";
import {
  buildMetricQuery,
  isPlatformMetric,
  scrubMetricLabels,
  type PlatformMetric,
} from "../../domain/observability/metric-catalog";

/** 时间序列上的一个采样点。 */
export interface MetricPoint {
  readonly ts: string;
  readonly value: number;
}

/** 一条时间序列（openapi `MetricsResponse.series[]`）。 */
export interface MetricSeries {
  readonly metric: string;
  readonly labels: Record<string, string>;
  readonly points: readonly MetricPoint[];
}

/** 发给指标后端的区间查询请求。 */
export interface MetricRangeQuery {
  /** 由平台生成的 PromQL 表达式（调用方**不可**自定义）。 */
  readonly expr: string;
  readonly range_start: string;
  readonly range_end: string;
  readonly step_sec: number;
}

/**
 * 指标后端端口（Prometheus 的 `query_range`）。
 *
 * 应用层只认这个接口，不认 Prometheus——换后端（M3 之后可能换成
 * 平台自建的 `metric_series`）只换基础设施层的实现。
 */
export interface MetricQueryPort {
  queryRange(query: MetricRangeQuery): Promise<readonly MetricSeries[]>;
}

/** 指标查询命令（不含租户与项目——它们来自 `ctx`）。 */
export interface MetricQueryCommand {
  readonly metric: PlatformMetric;
  readonly agent_id: string;
  readonly range_start: string;
  readonly range_end: string;
  readonly step_sec: number;
}

/** 指标查询结果（openapi `MetricsResponse`）。 */
export interface MetricQueryResult {
  readonly metric: PlatformMetric;
  readonly series: readonly MetricSeries[];
  readonly step_sec: number;
  readonly range_start: string;
  readonly range_end: string;
}

/**
 * 读取某个智能体的指标序列。
 *
 * 依赖：
 *   - `MetricQueryPort`：指标后端（基础设施层实现）；
 *   - `AgentProjectScopeRepository`：智能体**是否属于本项目**。
 *     路径里有 `project_id` 和 `agent_id`，但"这个 agent 在这个项目里吗"
 *     是必须验证的事实——否则一个在本项目有 `agent:metric_read` 权限的
 *     人，只要知道别的 agent_id，就能把别人的指标查出来。
 */
export class GetAgentMetricsUseCase {
  constructor(
    private readonly query: MetricQueryPort,
    private readonly scope: AgentProjectScopeRepository,
    /** 单次查询的最大时间跨度（秒）——O-26 的限幅值，来自配置。 */
    private readonly maxRangeSec: number,
  ) {}

  async execute(command: MetricQueryCommand, ctx: RequestContext): Promise<MetricQueryResult> {
    if (!isPlatformMetric(command.metric)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "metric 取值非法", {
        field: "metric",
        reason: "取值必须是平台指标目录内的指标名",
      });
    }

    const startMs = Date.parse(command.range_start);
    const endMs = Date.parse(command.range_end);
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "时间范围非法", {
        field: "range_start",
        reason: "range_start 与 range_end 必须是 ISO 8601 时间戳",
      });
    }
    if (startMs >= endMs) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "时间范围非法", {
        field: "range_start",
        reason: "range_start 必须早于 range_end",
      });
    }
    if ((endMs - startMs) / 1000 > this.maxRangeSec) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "时间范围超出上限", {
        field: "range_end",
        reason: `单次查询的时间跨度不得超过 ${this.maxRangeSec} 秒`,
      });
    }

    // 智能体必须属于本项目——路径参数不构成授权。
    const exists = await this.scope.existsInProject(ctx, command.agent_id, ctx.project_id);
    if (!exists) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "智能体不存在于本项目", {
        resource_type: "agent",
        resource_id: command.agent_id,
      });
    }

    const expr = buildMetricQuery(
      command.metric,
      {
        tenant_id: ctx.tenant_id,
        project_id: ctx.project_id,
        agent_id: command.agent_id,
      },
      command.step_sec,
    );

    const raw = await this.query.queryRange({
      expr,
      range_start: command.range_start,
      range_end: command.range_end,
      step_sec: command.step_sec,
    });

    // 纵深防御：结果侧再剔一次（O-27）。
    const series = raw
      .filter((item) => belongsToScope(item, ctx))
      .map((item) => ({
        metric: command.metric,
        labels: scrubMetricLabels(command.metric, item.labels),
        points: item.points,
      }));

    return {
      metric: command.metric,
      series,
      step_sec: command.step_sec,
      range_start: command.range_start,
      range_end: command.range_end,
    };
  }
}

/**
 * 判断一条序列是不是本作用域的。
 *
 * 规则：
 *   - 标签里**没有** `tenant_id` 的序列**丢弃**——平台自己的指标必须带租户标签，
 *     不带就说明它不是平台指标（或者是别的后端塞进来的），不能因为"看起来
 *     没带别人的租户"就放行；
 *   - `tenant_id` / `project_id` 与 `ctx` 不一致的**丢弃**。
 */
function belongsToScope(item: MetricSeries, ctx: RequestContext): boolean {
  const tenantId = item.labels["tenant_id"];
  if (tenantId === undefined || tenantId !== ctx.tenant_id) {
    return false;
  }
  const projectId = item.labels["project_id"];
  if (projectId !== undefined && projectId !== ctx.project_id) {
    return false;
  }
  return true;
}

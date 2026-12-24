/**
 * 平台指标查询的**端口**（Port）。
 *
 * **契约依据**：
 *   - `docs/platform/observability.md` §8（O-23 ~ O-27：对外只通过平台
 *     `metric_query` 服务，强制注入租户过滤，闭集外标签剔除）；
 *   - `docs/platform/alert-rules.md` §4（告警的能力级聚合语义）与
 *     R-10（告警与对外指标查询**同源**）；
 *   - [ADR-0018](../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 2 / 3 / 15（端口上提为包；新增瞬时查询）。
 *
 * ## 为什么这个端口住在**包里**而不是 `apps/api` 里
 *
 * 告警引擎（`apps/worker-alert`）必须经由**同一条**代码路径取数——
 * 否则"控制台看到的"与"告警算出来的"就会分叉，那正是 C-29 最初要消灭的问题。
 * 而 `apps/*` 之间**不得**互相依赖（工程规范 ES-04），所以端口与它的
 * 基础设施实现**必须**住在 `packages/` 里，由两个 app 共同依赖
 * （ADR-0018 决策 15 第 51 条）。
 *
 * ## 两种查询形状，**两者不能混**
 *
 * | 方法         | 返回              | 谁用                                     |
 * | ------------ | ----------------- | ---------------------------------------- |
 * | `queryRange` | 时间序列          | 控制台的 `getAgentMetrics`（按 agent 展开） |
 * | `queryInstant` | **单个标量**或 `null` | 告警引擎（能力级**聚合值**）           |
 *
 * 告警要的从来不是"某个 agent 的原始序列"，而是"`error_rate` 这个**能力**
 * 在当前目标集合上的聚合值"——一个数。
 *
 * ## `queryInstant` 的 `null` 与"抛错"必须严格区分（决策 3 第 8 / 9 条）
 *
 * - `null`：查询**成功**但**无结果**（PromQL 空结果、分母为 0、值非有限）。
 *   这是**正常的业务状态**，按 R-40 当 `0` 处理、不触发。
 * - **抛错**：表达式语法错误 / 后端不可用。这是**故障**。
 *
 * 把故障读成"条件不满足"会让 M=3 的恢复去抖在一次后端抖动后把
 * **全平台**的 `firing` 实例误判为 `resolved`——一次指标抖动引发全平台假恢复。
 * 所以这个区分是**类型层面**的（`number` / `null` / 抛错），而不是靠调用方约定。
 */

/** 时间序列上的一个采样点。 */
export interface MetricPoint {
  /** 采样时刻（ISO 8601）。 */
  readonly ts: string;
  /** 采样值。 */
  readonly value: number;
}

/** 一条时间序列（openapi `MetricsResponse.series[]`）。 */
export interface MetricSeries {
  /** 指标名（Prometheus 里取 `__name__`）。 */
  readonly metric: string;
  /** 标签字典（已剔除闭集外的标签）。 */
  readonly labels: Record<string, string>;
  /** 采样点。 */
  readonly points: readonly MetricPoint[];
}

/** 发给指标后端的**区间**查询请求。 */
export interface MetricRangeQuery {
  /** 由平台生成的 PromQL 表达式（调用方**不可**自定义）。 */
  readonly expr: string;
  /** 起始时刻（ISO 8601）。 */
  readonly range_start: string;
  /** 结束时刻（ISO 8601）。 */
  readonly range_end: string;
  /** 采样步长（秒）。 */
  readonly step_sec: number;
}

/** 发给指标后端的**瞬时**查询请求。 */
export interface MetricInstantQuery {
  /** 由平台生成的 PromQL 表达式（调用方**不可**自定义）。 */
  readonly expr: string;
  /** 求值时刻（ISO 8601）；缺省取后端当前时间。 */
  readonly at?: string;
}

/**
 * 指标后端端口。
 *
 * 应用层只认这个接口，不认 Prometheus——换后端只换基础设施层的实现。
 */
export interface MetricQueryPort {
  /** 区间查询：返回时间序列。 */
  queryRange(query: MetricRangeQuery): Promise<readonly MetricSeries[]>;

  /**
   * 瞬时查询：返回**一个标量**。
   *
   * @returns 数值；**无结果**时返回 `null`。
   * @throws 表达式语法错误 / 后端不可用（`50002 DEPENDENCY_UNAVAILABLE`）。
   */
  queryInstant(query: MetricInstantQuery): Promise<number | null>;
}

/**
 * `@agentvisor/metrics` —— 平台指标查询端口与基础设施实现。
 *
 * **契约依据**：
 *   - `docs/platform/observability.md` §8（O-23 ~ O-27）；
 *   - `docs/platform/alert-rules.md` §4 / R-10；
 *   - [ADR-0018](../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 2 / 3 / 15。
 *
 * ## 这个包解决的是**口径分裂**
 *
 * 控制台看指标走 `queryRange`，告警算指标走 `queryInstant`——但它们
 * **共用同一个后端适配器、同一套错误映射**。换指标后端时两者**同时**切换，
 * 不存在"控制台已切、告警还在查旧库"的中间态。
 *
 * | 出口         | 内容                                        |
 * | ------------ | ------------------------------------------- |
 * | `metric-query.port.ts` | 端口（区间 + 瞬时）与数据类型     |
 * | `prometheus-metric-query.ts` | Prometheus 实现（基础设施层） |
 */

export type {
  MetricInstantQuery,
  MetricPoint,
  MetricQueryPort,
  MetricRangeQuery,
  MetricSeries,
} from "./metric-query.port";

export { PrometheusMetricQuery } from "./prometheus-metric-query";
export type { PrometheusFetchLike, PrometheusMetricQueryOptions } from "./prometheus-metric-query";

/**
 * 平台指标目录与**标签闭集**的领域规则测试。
 *
 * 契约依据：
 *   - `docs/platform/observability.md` §4（指标目录，8 个，**唯一真源**）、
 *     §4.1（标签集闭集）、O-08（闭集外一律不暴露）、O-09（心跳内嵌指标不外露）；
 *   - `docs/contracts/openapi.yaml` 的 `getAgentMetrics` 枚举（对外唯一的指标名来源）；
 *   - M3-1（指标目录与 openapi 枚举**完全一致**，无多余无缺失）；
 *   - M3-2（标签集是闭集，高基数属性 **0 次**出现在指标标签中）。
 *
 * ## 为什么这块要单独测
 *
 * 指标目录是**对外契约面**：调用方能查什么、每条序列带哪些标签，全由这张表决定。
 * 它错的时候不会报错——只会：
 *   - 多暴露一个不该暴露的指标（或者少暴露一个该暴露的）；
 *   - 标签集**悄悄多出**一个高基数属性（`trace_id` 之类），把 Prometheus 的
 *     基数炸掉，而平台自己一点异常都看不到。
 *
 * 高基数是这类系统最贵的一种错：它不会立刻出事，会在**流量涨上来那天**
 * 以"Prometheus 内存爆了"的形式出现，而那时已经查不出是谁加的标签。
 * 所以这里逐条钉死。
 *
 * 用例编号：TC-METRIC-CAT-1 ~ TC-METRIC-CAT-9。
 */

import {
  FORBIDDEN_METRIC_LABELS,
  METRIC_LABEL_SETS,
  METRIC_PROM_SERIES,
  METRIC_VALUE_KINDS,
  PLATFORM_METRICS,
  assertMetricLabelSetClosed,
  buildMetricQuery,
  isPlatformMetric,
  type PlatformMetric,
} from "../../src/domain/observability/metric-catalog";

/** 查询作用域：租户 / 项目 / 智能体三元组（平台强制注入，调用方不可传）。 */
const SCOPE = {
  tenant_id: "tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
};

describe("平台指标目录（M3-1：与 openapi 枚举完全一致）", () => {
  it("指标名闭集恰好是 8 个，与 `getAgentMetrics` 枚举逐字一致", () => {
    expect([...PLATFORM_METRICS]).toEqual([
      "agent_call_total",
      "agent_call_duration_ms",
      "agent_errors_total",
      "agent_inflight",
      "agent_qps",
      "agent_online",
      "task_total",
      "task_duration_ms",
    ]);
  });

  it("闭集里没有心跳内嵌的运行时事实（O-09：`memory_mb` / `queue_depth` 不外露）", () => {
    expect(PLATFORM_METRICS).not.toContain("agent_memory_mb");
    expect(PLATFORM_METRICS).not.toContain("agent_queue_depth");
  });

  it("每个指标都有唯一的 Prometheus 序列名与量纲分类", () => {
    const series = PLATFORM_METRICS.map((metric) => METRIC_PROM_SERIES[metric]);
    expect(new Set(series).size).toBe(PLATFORM_METRICS.length);
    for (const metric of PLATFORM_METRICS) {
      expect(METRIC_VALUE_KINDS[metric]).toBeDefined();
    }
    expect(METRIC_VALUE_KINDS["agent_call_total"]).toBe("counter");
    expect(METRIC_VALUE_KINDS["agent_call_duration_ms"]).toBe("histogram");
    expect(METRIC_VALUE_KINDS["agent_online"]).toBe("gauge");
  });

  it("闭集判定只认目录内的指标名（未知指标名不被当成合法）", () => {
    expect(isPlatformMetric("agent_call_total")).toBe(true);
    expect(isPlatformMetric("agent_memory_mb")).toBe(false);
    expect(isPlatformMetric("")).toBe(false);
  });
});

describe("指标标签集是闭集（M3-2）", () => {
  it("每个指标都有标签集，且标签集里**没有**高基数属性", () => {
    for (const metric of PLATFORM_METRICS) {
      const labels = METRIC_LABEL_SETS[metric];
      expect(labels.length).toBeGreaterThan(0);
      for (const label of labels) {
        expect(FORBIDDEN_METRIC_LABELS).not.toContain(label);
      }
    }
  });

  it("高基数黑名单覆盖 `trace_id` / `span_id` / `request_id`（O-11 / M3-2）", () => {
    expect(FORBIDDEN_METRIC_LABELS).toContain("trace_id");
    expect(FORBIDDEN_METRIC_LABELS).toContain("span_id");
    expect(FORBIDDEN_METRIC_LABELS).toContain("request_id");
  });

  it("闭集外标签被拒（闭集不是建议，是硬约束）", () => {
    expect(() =>
      assertMetricLabelSetClosed("agent_call_total", ["tenant_id", "agent_id"]),
    ).not.toThrow();
    expect(() => assertMetricLabelSetClosed("agent_call_total", ["tenant_id", "trace_id"])).toThrow(
      /trace_id/,
    );
    expect(() => assertMetricLabelSetClosed("agent_qps", ["tenant_id", "capability"])).toThrow(
      /capability/,
    );
  });

  it("`agent_qps` / `agent_inflight` / `agent_online` 的标签集比 `agent_call_total` 窄", () => {
    expect(METRIC_LABEL_SETS["agent_qps"].length).toBeLessThan(
      METRIC_LABEL_SETS["agent_call_total"].length,
    );
    expect(METRIC_LABEL_SETS["agent_qps"]).not.toContain("capability");
  });
});

describe("查询表达式由平台生成（O-24：强制注入租户过滤）", () => {
  it("表达式带上租户 / 项目 / 智能体三个强制标签", () => {
    const expr = buildMetricQuery("agent_call_total", SCOPE, 60);
    expect(expr).toContain(`tenant_id="${SCOPE.tenant_id}"`);
    expect(expr).toContain(`project_id="${SCOPE.project_id}"`);
    expect(expr).toContain(`agent_id="${SCOPE.agent_id}"`);
  });

  it("调用方**无法**把租户换成别的值——租户只来自平台注入的作用域", () => {
    const expr = buildMetricQuery("agent_call_total", SCOPE, 60);
    expect(expr.match(/tenant_id=/g)).toHaveLength(1);
    expect(expr).not.toContain("tenant_id=~");
  });

  it("直方图类指标走 `histogram_quantile`，把 `le` 聚合掉（标签闭集不被破坏）", () => {
    const expr = buildMetricQuery("agent_call_duration_ms", SCOPE, 60);
    expect(expr).toContain("histogram_quantile");
    expect(expr).not.toMatch(/=\s*"[0-9.]+"/);
    // `le` 只允许出现在 `sum by (...)` 的分组键里，不能作为输出标签漏出去
    expect(expr).toContain("le,");
  });

  it("直方图的 `sum by` 分组键就是该指标的闭集标签（不多不少）", () => {
    const expr = buildMetricQuery("agent_call_duration_ms", SCOPE, 60);
    const byGroup = /sum by \(([^)]*)\)/.exec(expr)?.[1] ?? "";
    const grouped = byGroup
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "" && part !== "le");
    expect(grouped.sort()).toEqual([...METRIC_LABEL_SETS["agent_call_duration_ms"]].sort());
  });

  it("未知指标名直接抛错（闭集不是运行时可绕过的）", () => {
    expect(() => buildMetricQuery("nope" as PlatformMetric, SCOPE, 60)).toThrow();
  });
});

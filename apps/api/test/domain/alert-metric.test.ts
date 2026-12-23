/**
 * 告警指标字典与表达式预置的**领域规则**测试。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` §4（能力名 → PromQL 语义对照表，**唯一真源**）、
 *     R-06 / R-07（`expr` 平台预置、用户不可自定义）、R-08（`[WINDOW]` 落库时展开）、
 *     R-11（阈值量纲）、R-12（能力名闭集）。
 *
 * ## 为什么这块要单独测
 *
 * `expr` 是**平台写死的语义**：同名能力在所有租户里必须是同一套表达式，
 * 否则同一个阈值在不同租户之间不可比（这正是 C-29 裁决的动机）。
 * 一旦表达式被改错，平台**没有任何机制能发现**——它不会报错，
 * 只是让某些规则永远不触发、某些规则永远触发。
 *
 * 所以这里逐条断言：闭集、模板内容、窗口展开、量纲。
 */

import {
  ALERT_CHANNELS,
  ALERT_METRIC_CLASSES,
  ALERT_METRIC_DEFAULT_WINDOW_SEC,
  ALERT_METRICS,
  ALERT_OPERATORS,
  ALERT_SEVERITIES,
  ALERT_STATUSES,
  ALERT_TARGET_TYPES,
  buildAlertExpr,
  toPromDuration,
  type AlertMetric,
} from "../../src/domain/alerting/alert-metric";

describe("告警指标字典（§4 能力名 → PromQL 语义）", () => {
  it("能力名闭集恰好是 7 个平台能力名（R-12）", () => {
    expect([...ALERT_METRICS]).toEqual([
      "error_rate",
      "p99_latency_ms",
      "qps",
      "heartbeat_lost",
      "offline_duration_sec",
      "inflight",
      "task_fail_rate",
    ]);
  });

  it("比较符闭集是 5 个（DDL CHECK 约束）", () => {
    expect([...ALERT_OPERATORS]).toEqual(["gt", "gte", "lt", "lte", "eq"]);
  });

  it("严重级别闭集是 3 个", () => {
    expect([...ALERT_SEVERITIES]).toEqual(["info", "warning", "critical"]);
  });

  it("目标类型闭集是 3 个", () => {
    expect([...ALERT_TARGET_TYPES]).toEqual(["agent", "deployment", "project"]);
  });

  it("告警实例状态闭集是 3 个（R-01 的 `alt_` 侧）", () => {
    expect([...ALERT_STATUSES]).toEqual(["firing", "resolved", "acked"]);
  });

  it("通知渠道闭集是 4 个（R-32）", () => {
    expect([...ALERT_CHANNELS]).toEqual(["console", "webhook", "email", "im"]);
  });

  it("每个能力都有唯一的 PromQL 模板（§4：每个能力只有一套语义）", () => {
    const templates = ALERT_METRICS.map((metric) => buildAlertExpr(metric, 300));
    expect(new Set(templates).size).toBe(ALERT_METRICS.length);
    for (const expr of templates) {
      expect(expr).not.toContain("[WINDOW]");
    }
  });

  it("每个能力都有默认窗口与量纲分类", () => {
    for (const metric of ALERT_METRICS) {
      expect(ALERT_METRIC_DEFAULT_WINDOW_SEC[metric]).toBeGreaterThan(0);
      expect(ALERT_METRIC_CLASSES[metric]).toBeDefined();
    }
    // §4 表里的默认窗口
    expect(ALERT_METRIC_DEFAULT_WINDOW_SEC["error_rate"]).toBe(300);
    expect(ALERT_METRIC_DEFAULT_WINDOW_SEC["task_fail_rate"]).toBe(600);
  });
});

describe("Prometheus 时长格式（R-08：`[WINDOW]` 落库时展开）", () => {
  it("整分钟折成分钟（300s → 5m）", () => {
    expect(toPromDuration(300)).toBe("5m");
    expect(toPromDuration(600)).toBe("10m");
    expect(toPromDuration(60)).toBe("1m");
  });

  it("整小时折成小时", () => {
    expect(toPromDuration(3600)).toBe("1h");
    expect(toPromDuration(7200)).toBe("2h");
  });

  it("不整除时保留秒", () => {
    expect(toPromDuration(45)).toBe("45s");
    expect(toPromDuration(90)).toBe("1m30s");
    expect(toPromDuration(3660)).toBe("1h1m");
  });

  it("非正整数窗口被拒（DDL CHECK `window_sec > 0`）", () => {
    expect(() => toPromDuration(0)).toThrow();
    expect(() => toPromDuration(-1)).toThrow();
    expect(() => toPromDuration(1.5)).toThrow();
  });
});

describe("表达式预置（R-07 / R-08 / R-09 / C-29）", () => {
  it("窗口占位被替换成展开后的时长", () => {
    expect(buildAlertExpr("error_rate", 300)).toContain("[5m]");
    expect(buildAlertExpr("task_fail_rate", 600)).toContain("[10m]");
  });

  it("租户 / 项目 / 目标变量以**占位符**形式保留，不落具体值（R-09）", () => {
    const expr = buildAlertExpr("qps", 300);
    expect(expr).toContain("$tenant_id");
    expect(expr).toContain("$project_id");
    expect(expr).toContain("$agent_id");
    // 变量是"待注入的占位符"，不是"已写入的值"
    expect(expr).not.toMatch(/tn_[0-9A-Z]/);
  });

  it('`error_rate` 排除 `call_kind="debug"`（C-60）', () => {
    const expr = buildAlertExpr("error_rate", 300);
    expect(expr).toContain('call_kind!="debug"');
  });

  it("`p99_latency_ms` / `qps` 同样排除 `debug`（C-60）", () => {
    expect(buildAlertExpr("p99_latency_ms", 300)).toContain('call_kind!="debug"');
    expect(buildAlertExpr("qps", 300)).toContain('call_kind!="debug"');
  });

  it("`inflight` 是 gauge 类指标：用 `max_over_time` 而不是 `rate`", () => {
    const expr = buildAlertExpr("inflight", 300);
    expect(expr).toContain("max_over_time(agent_inflight");
    expect(expr).not.toContain("rate(");
  });

  it("`heartbeat_lost` 统计在线标志翻转次数", () => {
    expect(buildAlertExpr("heartbeat_lost", 300)).toContain("sum(changes(agent_online");
  });

  it("`offline_duration_sec` 用 `unless` 排除在线序列", () => {
    const expr = buildAlertExpr("offline_duration_sec", 300);
    expect(expr).toContain("unless on(agent_id)");
    expect(expr).toContain("timestamp(agent_online");
  });

  it("`task_fail_rate` 的分子只算失败 / 超时 / 取消", () => {
    const expr = buildAlertExpr("task_fail_rate", 600);
    expect(expr).toContain('status=~"failed|timeout|canceled"');
  });

  it("比率类能力是**先求和再相除**，不是各序列比值的平均（§4 备注）", () => {
    const expr = buildAlertExpr("error_rate", 300);
    expect(expr).toContain("sum(rate(agent_errors_total");
    expect(expr).toContain("/ sum(rate(agent_call_total");
  });

  it("不同能力得到不同表达式", () => {
    const exprs = new Set(ALERT_METRICS.map((metric: AlertMetric) => buildAlertExpr(metric, 300)));
    expect(exprs.size).toBe(ALERT_METRICS.length);
  });
});

describe("阈值量纲（R-11）", () => {
  it("比率类能力的阈值是 0~1 的比例", () => {
    expect(ALERT_METRIC_CLASSES["error_rate"]).toBe("ratio");
    expect(ALERT_METRIC_CLASSES["task_fail_rate"]).toBe("ratio");
  });

  it("计数类能力的阈值是绝对值", () => {
    expect(ALERT_METRIC_CLASSES["qps"]).toBe("count");
    expect(ALERT_METRIC_CLASSES["inflight"]).toBe("count");
    expect(ALERT_METRIC_CLASSES["heartbeat_lost"]).toBe("count");
  });

  it("时延类单位是毫秒、时长类单位是秒", () => {
    expect(ALERT_METRIC_CLASSES["p99_latency_ms"]).toBe("latency");
    expect(ALERT_METRIC_CLASSES["offline_duration_sec"]).toBe("duration");
  });
});

/**
 * 告警能力模板表 —— **平台能力名 → PromQL 语义**的唯一代码真源。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` §4（对照表，**唯一真源**）、§6（去抖参数）、
 *     R-06 / R-07（`expr` 由平台按 `metric` 预置，用户不可自定义）、
 *     R-08（`[WINDOW]` 落库时展开）、R-09（租户 / 项目 / 目标变量由引擎在求值前注入）、
 *     R-10（引擎强制注入租户过滤）、R-11（阈值量纲）、R-12（能力名闭集）；
 *   - `docs/conflict-ledger.md` C-29（`expr` 平台预置）、C-30（指标租户隔离）、
 *     C-60（`call_kind='debug'` 不计入 SLA 口径）、C-118（C-29 的重新解释）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 4（能力模板表是代码里的唯一真源，与 §4 逐条比对，由门禁守护）。
 *
 * ## 为什么这张表必须**逐字**对齐 §4
 *
 * 同名能力在所有租户里必须是**同一套**表达式，否则同一个阈值在不同租户之间
 * 不可比——一个租户的 `error_rate` 含 `debug`、另一个不含，比出来的数没有意义。
 * 这正是 C-29 裁决的动机。
 *
 * 代价是：改这张表等于改**所有租户**的告警语义。所以它比任何业务代码都难改，
 * 也因此值得有一层专门的测试逐条钉住（见 `packages/alert/test/alert-capability.test.ts`）
 * 以及一道**门禁**（`tools/contract-check/check_metric_catalog.py` 的 MC-8 ~ MC-11）。
 *
 * ## 为什么它住在**包里**
 *
 * `apps/api`（规则 CRUD）与 `apps/worker-alert`（评估循环）必须共用**同一张**表——
 * 两份实现等于两个口径（ADR-0018 决策 14）。而 `apps/*` 之间**不得**互相依赖
 * （工程规范 ES-04），所以它住在 `packages/alert/`。
 *
 * ## 领域层保持纯 TypeScript
 *
 * 不引 NestJS、不引数据库驱动、不引 HTTP 客户端（工程规范 ES-10）。
 */

/** 平台能力名闭集（DDL 的 `alert_rules.metric` CHECK 约束闭集）。 */
export const ALERT_METRICS = [
  "error_rate",
  "p99_latency_ms",
  "qps",
  "heartbeat_lost",
  "offline_duration_sec",
  "inflight",
  "task_fail_rate",
] as const;

/** 平台能力名。 */
export type AlertMetric = (typeof ALERT_METRICS)[number];

/** 比较符（DDL CHECK 约束闭集）。 */
export const ALERT_OPERATORS = ["gt", "gte", "lt", "lte", "eq"] as const;

/** 比较符。 */
export type AlertOperator = (typeof ALERT_OPERATORS)[number];

/** 严重级别（DDL CHECK 约束闭集）。 */
export const ALERT_SEVERITIES = ["info", "warning", "critical"] as const;

/** 严重级别。 */
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

/** 监控对象类型（DDL CHECK 约束闭集）。 */
export const ALERT_TARGET_TYPES = ["agent", "deployment", "project"] as const;

/** 监控对象类型。 */
export type AlertTargetType = (typeof ALERT_TARGET_TYPES)[number];

/** 告警实例状态（DDL CHECK 约束闭集）。 */
export const ALERT_STATUSES = ["firing", "resolved", "acked"] as const;

/** 告警实例状态。 */
export type AlertStatus = (typeof ALERT_STATUSES)[number];

/** 通知渠道（R-32）。 */
export const ALERT_CHANNELS = ["console", "webhook", "email", "im"] as const;

/** 通知渠道。 */
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

/**
 * 阈值的**量纲类别**（R-11）。
 *
 * - `ratio`：比例，阈值必须落在 0~1；
 * - `count`：计数 / 并发数，阈值是非负绝对值；
 * - `latency`：时延，单位毫秒；
 * - `duration`：时长，单位秒。
 */
export type AlertMetricClass = "ratio" | "count" | "latency" | "duration";

/** 一个平台告警能力的**全部**语义。 */
export interface AlertCapability {
  /** 能力名（`alert_rules.metric` 的取值）。 */
  readonly metric: AlertMetric;
  /**
   * PromQL 模板（`[WINDOW]` 是唯一的占位符）。
   *
   * `$tenant_id` / `$project_id` / `$agent_id` / `$deployment_id` 是
   * **变量占位符**，由告警引擎在求值前注入，**不**把具体值写进库里（R-09）。
   */
  readonly template: string;
  /** 默认窗口（秒）——§4 表的"默认窗口"列。 */
  readonly defaultWindowSec: number;
  /** 聚合方式——§4 表的"聚合方式"列。 */
  readonly aggregation: string;
  /** 单位——§4 表的"单位"列。 */
  readonly unit: string;
  /** 阈值量纲类别（R-11）。 */
  readonly metricClass: AlertMetricClass;
}

/**
 * 平台内置能力表（§4 对照表，**逐字**复制）。
 *
 * 这是**代码真源**——`docs/platform/alert-rules.md` §4 是**文档真源**，
 * 两者由门禁 `check_metric_catalog.py` 逐条比对（能力名 / 模板 / 默认窗口 / 单位）。
 */
export const ALERT_CAPABILITIES: Readonly<Record<AlertMetric, AlertCapability>> = {
  error_rate: {
    metric: "error_rate",
    template:
      'sum(rate(agent_errors_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[WINDOW])) ' +
      '/ sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[WINDOW]))',
    defaultWindowSec: 300,
    aggregation: "全局比值（先求和再相除，**不是**各序列比值的平均）",
    unit: "比例 0~1",
    metricClass: "ratio",
  },
  p99_latency_ms: {
    metric: "p99_latency_ms",
    template:
      'histogram_quantile(0.99, sum by (le) (rate(agent_call_duration_ms_bucket{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[WINDOW])))',
    defaultWindowSec: 300,
    aggregation: "`histogram_quantile` over `le`",
    unit: "毫秒",
    metricClass: "latency",
  },
  qps: {
    metric: "qps",
    template:
      'sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[WINDOW]))',
    defaultWindowSec: 300,
    aggregation: "`sum(rate(...))`",
    unit: "请求/秒",
    metricClass: "count",
  },
  inflight: {
    metric: "inflight",
    template:
      'max_over_time(agent_inflight{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[WINDOW])',
    defaultWindowSec: 300,
    aggregation: "窗口内取最大值（gauge 类指标不可用 `rate`）",
    unit: "并发数",
    metricClass: "count",
  },
  heartbeat_lost: {
    metric: "heartbeat_lost",
    template:
      'sum(changes(agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[WINDOW]))',
    defaultWindowSec: 300,
    aggregation: "`sum(changes(...))`，统计在线标志翻转次数",
    unit: "次",
    metricClass: "count",
  },
  offline_duration_sec: {
    metric: "offline_duration_sec",
    template:
      '(time() - timestamp(agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"})) ' +
      'unless on(agent_id) (agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"} == 1)',
    defaultWindowSec: 300,
    aggregation: "瞬时值（`unless` 排除在线序列）",
    unit: "秒",
    metricClass: "duration",
  },
  task_fail_rate: {
    metric: "task_fail_rate",
    template:
      'sum(rate(task_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",status=~"failed|timeout|canceled"}[WINDOW])) ' +
      '/ sum(rate(task_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[WINDOW]))',
    defaultWindowSec: 600,
    aggregation: "全局比值",
    unit: "比例 0~1",
    metricClass: "ratio",
  },
};

/** 每个能力的量纲类别（R-11）。 */
export const ALERT_METRIC_CLASSES: Readonly<Record<AlertMetric, AlertMetricClass>> =
  Object.fromEntries(
    ALERT_METRICS.map((metric) => [metric, ALERT_CAPABILITIES[metric].metricClass]),
  ) as Readonly<Record<AlertMetric, AlertMetricClass>>;

/** 每个能力的默认窗口（秒）——§4 表的"默认窗口"列。 */
export const ALERT_METRIC_DEFAULT_WINDOW_SEC: Readonly<Record<AlertMetric, number>> =
  Object.fromEntries(
    ALERT_METRICS.map((metric) => [metric, ALERT_CAPABILITIES[metric].defaultWindowSec]),
  ) as Readonly<Record<AlertMetric, number>>;

/** 每个能力的 PromQL 模板（§4 表的"PromQL"列）。 */
export const ALERT_METRIC_TEMPLATES: Readonly<Record<AlertMetric, string>> = Object.fromEntries(
  ALERT_METRICS.map((metric) => [metric, ALERT_CAPABILITIES[metric].template]),
) as Readonly<Record<AlertMetric, string>>;

/**
 * 把秒数转成 Prometheus 的时长字面量。
 *
 * Prometheus 的时长语法是 `<数字><单位>` 的**串联**，单位 ∈ `ms / s / m / h / d / w / y`。
 * 所以 `90` 秒必须写成 `1m30s` 而不是 `1.5m`——`1.5m` 不是合法的 Prometheus 时长。
 *
 * 折算规则：大单位能整除就往上折（300 → `5m`），余下的部分用更小的单位补齐。
 * 这样落库的表达式可以直接复制到 Prometheus 里验证（R-08 的排障诉求）。
 */
export function toPromDuration(seconds: number): string {
  if (!Number.isInteger(seconds) || seconds <= 0) {
    throw new Error(`窗口秒数必须是正整数，收到：${String(seconds)}`);
  }

  const parts: string[] = [];
  let remaining = seconds;

  const hours = Math.floor(remaining / 3600);
  remaining -= hours * 3600;
  const minutes = Math.floor(remaining / 60);
  remaining -= minutes * 60;

  if (hours > 0) {
    parts.push(`${hours}h`);
  }
  if (minutes > 0) {
    parts.push(`${minutes}m`);
  }
  if (remaining > 0) {
    parts.push(`${remaining}s`);
  }

  return parts.join("");
}

/**
 * 按能力名生成**已展开**的表达式（R-07 + R-08）。
 *
 * 这是写库时的唯一入口：无论创建还是更新规则，表达式都从这里取，
 * 用户永远没有机会注入自定义表达式（`AlertRuleUpsert` 也根本没有 `expr` 字段）。
 */
export function buildAlertExpr(metric: AlertMetric, windowSec: number): string {
  const capability = ALERT_CAPABILITIES[metric];
  if (capability === undefined) {
    throw new Error(`未知告警能力名：${String(metric)}`);
  }
  // **全局**替换：比率类能力的模板里有**两处**窗口（分子与分母各一处），
  // 只替换第一处会留下一半未展开的占位符——落库的表达式直接不能跑。
  return capability.template.replace(/\[WINDOW\]/g, `[${toPromDuration(windowSec)}]`);
}

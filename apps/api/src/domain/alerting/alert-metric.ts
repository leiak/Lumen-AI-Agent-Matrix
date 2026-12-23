/**
 * 告警指标字典 —— **平台能力名 → PromQL 语义**的唯一代码真源。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` §4（对照表，**唯一真源**）、
 *     R-06 / R-07（`expr` 由平台按 `metric` 预置，用户不可自定义）、
 *     R-08（`[WINDOW]` 落库时展开）、R-09（租户 / 项目 / 目标变量由引擎在求值前注入）、
 *     R-10（引擎强制注入租户过滤）、R-11（阈值量纲）、R-12（能力名闭集）。
 *   - `docs/conflict-ledger.md` C-29（`expr` 平台预置）、C-30（指标租户隔离）、
 *     C-60（`call_kind='debug'` 不计入 SLA 口径）。
 *
 * ## 为什么这张表必须**逐字**对齐 §4
 *
 * 同名能力在所有租户里必须是**同一套**表达式，否则同一个阈值在不同租户之间
 * 不可比——一个租户的 `error_rate` 含 `debug`、另一个不含，比出来的数没有意义。
 * 这正是 C-29 裁决的动机。
 *
 * 代价是：改这张表等于改**所有租户**的告警语义。所以它比任何业务代码都难改，
 * 也因此值得有一层专门的测试逐条钉住（见 `apps/api/test/domain/alert-metric.test.ts`）。
 *
 * ## 领域层保持纯 TypeScript
 *
 * 不引 NestJS、不引数据库驱动、不引 HTTP 客户端（工程规范 ES-10）。
 */

/** 平台能力名（DDL 的 `alert_rules.metric` CHECK 约束闭集）。 */
export type AlertMetric =
  | "error_rate"
  | "p99_latency_ms"
  | "qps"
  | "heartbeat_lost"
  | "offline_duration_sec"
  | "inflight"
  | "task_fail_rate";

/** 能力名闭集（与 DDL CHECK 约束逐字一致）。 */
export const ALERT_METRICS: readonly AlertMetric[] = [
  "error_rate",
  "p99_latency_ms",
  "qps",
  "heartbeat_lost",
  "offline_duration_sec",
  "inflight",
  "task_fail_rate",
];

/** 比较符（DDL CHECK 约束闭集）。 */
export type AlertOperator = "gt" | "gte" | "lt" | "lte" | "eq";

/** 比较符闭集。 */
export const ALERT_OPERATORS: readonly AlertOperator[] = ["gt", "gte", "lt", "lte", "eq"];

/** 严重级别（DDL CHECK 约束闭集）。 */
export type AlertSeverity = "info" | "warning" | "critical";

/** 严重级别闭集。 */
export const ALERT_SEVERITIES: readonly AlertSeverity[] = ["info", "warning", "critical"];

/** 监控对象类型（DDL CHECK 约束闭集）。 */
export type AlertTargetType = "agent" | "deployment" | "project";

/** 监控对象类型闭集。 */
export const ALERT_TARGET_TYPES: readonly AlertTargetType[] = ["agent", "deployment", "project"];

/** 告警实例状态（DDL CHECK 约束闭集）。 */
export type AlertStatus = "firing" | "resolved" | "acked";

/** 告警实例状态闭集。 */
export const ALERT_STATUSES: readonly AlertStatus[] = ["firing", "resolved", "acked"];

/** 通知渠道（R-32）。 */
export type AlertChannel = "console" | "webhook" | "email" | "im";

/** 通知渠道闭集。 */
export const ALERT_CHANNELS: readonly AlertChannel[] = ["console", "webhook", "email", "im"];

/**
 * 阈值的**量纲类别**（R-11）。
 *
 * - `ratio`：比例，阈值必须落在 0~1；
 * - `count`：计数 / 并发数，阈值是非负绝对值；
 * - `latency`：时延，单位毫秒；
 * - `duration`：时长，单位秒。
 */
export type AlertMetricClass = "ratio" | "count" | "latency" | "duration";

/**
 * 每个能力的量纲类别（R-11）。
 *
 * 这张表是**校验阈值合法性**的依据：比率类能力写成 `threshold=5`（意为 500%）
 * 在语义上是 nonsense——而数据库只认 NUMBER，拦不住。
 */
export const ALERT_METRIC_CLASSES: Readonly<Record<AlertMetric, AlertMetricClass>> = {
  error_rate: "ratio",
  task_fail_rate: "ratio",
  qps: "count",
  inflight: "count",
  heartbeat_lost: "count",
  p99_latency_ms: "latency",
  offline_duration_sec: "duration",
};

/** 每个能力的默认窗口（秒）——§4 表的"默认窗口"列。 */
export const ALERT_METRIC_DEFAULT_WINDOW_SEC: Readonly<Record<AlertMetric, number>> = {
  error_rate: 300,
  p99_latency_ms: 300,
  qps: 300,
  heartbeat_lost: 300,
  offline_duration_sec: 300,
  inflight: 300,
  task_fail_rate: 600,
};

/**
 * 平台内置的 PromQL 模板（§4 对照表，**逐字**复制）。
 *
 * `[WINDOW]` 是唯一的占位符，落库时按 `alert_rules.window_sec` 展开（R-08）。
 *
 * `$tenant_id` / `$project_id` / `$agent_id` / `$deployment_id` 是**变量占位符**，
 * 由告警引擎在求值前注入，**不**把具体值写进库里（R-09）。
 */
export const ALERT_METRIC_TEMPLATES: Readonly<Record<AlertMetric, string>> = {
  error_rate:
    'sum(rate(agent_errors_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[WINDOW])) ' +
    '/ sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[WINDOW]))',
  p99_latency_ms:
    'histogram_quantile(0.99, sum by (le) (rate(agent_call_duration_ms_bucket{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[WINDOW])))',
  qps: 'sum(rate(agent_call_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",call_kind!="debug"}[WINDOW]))',
  inflight:
    'max_over_time(agent_inflight{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[WINDOW])',
  heartbeat_lost:
    'sum(changes(agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[WINDOW]))',
  offline_duration_sec:
    '(time() - timestamp(agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"})) ' +
    'unless on(agent_id) (agent_online{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"} == 1)',
  task_fail_rate:
    'sum(rate(task_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id",status=~"failed|timeout|canceled"}[WINDOW])) ' +
    '/ sum(rate(task_total{tenant_id="$tenant_id",project_id="$project_id",agent_id=~"$agent_id"}[WINDOW]))',
};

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
  const template = ALERT_METRIC_TEMPLATES[metric];
  if (template === undefined) {
    throw new Error(`未知告警能力名：${String(metric)}`);
  }
  // **全局**替换：比率类能力的模板里有**两处**窗口（分子与分母各一处），
  // 只替换第一处会留下一半未展开的占位符——落库的表达式直接不能跑。
  return template.replace(/\[WINDOW\]/g, `[${toPromDuration(windowSec)}]`);
}

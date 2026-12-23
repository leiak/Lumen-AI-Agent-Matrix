/**
 * 平台指标目录 —— **对外可查询的指标名 / 标签集 / PromQL 语义**的代码真源。
 *
 * 契约依据：
 *   - `docs/platform/observability.md` §4（指标目录，8 个，**唯一真源**）、
 *     §4.1（标签集闭集）、§8（查询与租户隔离 C-30）；
 *   - `docs/contracts/openapi.yaml` 的 `getAgentMetrics` 枚举（对外唯一的指标名来源）；
 *   - `docs/platform/alert-rules.md` §4（平台能力名 → PromQL 语义，对应本目录的**聚合**侧）；
 *   - `docs/conflict-ledger.md` C-29（指标语义平台预置）、C-30（跨租户标签剔除）、
 *     C-60（`call_kind='debug'` 不计入 SLA 口径）。
 *
 * ## 为什么这张表是**代码里的**真源，而不是直接读 openapi
 *
 * `openapi.yaml` 是**契约面**（对外承诺什么），本表是**实现面**（平台算什么）。
 * 两者的关系是"**必须逐字一致**"，由门禁脚本 `check_metric_catalog.py` 双向比对
 * （M3-1）。之所以不把 openapi 当运行时真源：契约文件是**给调用方看**的，
 * 让运行时去解析一份 YAML 再拼 PromQL，等于把"契约漂移"从**编译期**推到
 * **运行期**——而契约漂移恰恰是这类系统最贵的错。
 *
 * ## 标签集为什么是**闭集**
 *
 * 指标标签是 Prometheus 基数的主要来源。每个新增标签都会把序列条数乘一遍，
 * 而 `trace_id` / `request_id` 这种**每次调用都不同**的值一旦混进标签，
 * 序列数会直接和 QPS 同阶——Prometheus 会在没有任何报错的情况下被拖垮。
 * 所以闭集不是"建议"，是**硬约束**（O-10 / M3-2）。
 *
 * ## 领域层保持纯 TypeScript
 *
 * 不引 NestJS、不引数据库驱动、不引 HTTP 客户端（工程规范 ES-10）。
 */

/** 对外可查询的指标名（`openapi.yaml` 的 `getAgentMetrics` 枚举，8 个）。 */
export type PlatformMetric =
  | "agent_call_total"
  | "agent_call_duration_ms"
  | "agent_errors_total"
  | "agent_inflight"
  | "agent_qps"
  | "agent_online"
  | "task_total"
  | "task_duration_ms";

/** 指标名闭集（O-08：闭集外一律不对外暴露）。 */
export const PLATFORM_METRICS: readonly PlatformMetric[] = [
  "agent_call_total",
  "agent_call_duration_ms",
  "agent_errors_total",
  "agent_inflight",
  "agent_qps",
  "agent_online",
  "task_total",
  "task_duration_ms",
];

/**
 * 指标标签名（闭集的类型面）。
 *
 * 这 8 个是**平台自己**定义的标签维度；Prometheus 会自动附加的
 * `__name__` / `le` / `job` / `instance` 不在闭集内——它们要么被聚合掉，
 * 要么在出参前被剔除（见 `scrubMetricLabels`）。
 */
export type MetricLabel =
  | "tenant_id"
  | "project_id"
  | "environment_id"
  | "agent_id"
  | "capability"
  | "call_kind"
  | "result"
  | "status";

/**
 * 每个指标的标签集（**全集**，O-10 / M3-2）。
 *
 * 逐字对齐 `docs/platform/observability.md` §4.1。
 */
export const METRIC_LABEL_SETS: Readonly<Record<PlatformMetric, readonly MetricLabel[]>> = {
  agent_call_total: [
    "tenant_id",
    "project_id",
    "environment_id",
    "agent_id",
    "capability",
    "call_kind",
    "result",
  ],
  agent_call_duration_ms: [
    "tenant_id",
    "project_id",
    "environment_id",
    "agent_id",
    "capability",
    "call_kind",
  ],
  agent_errors_total: [
    "tenant_id",
    "project_id",
    "environment_id",
    "agent_id",
    "capability",
    "call_kind",
    "result",
  ],
  agent_inflight: ["tenant_id", "project_id", "environment_id", "agent_id"],
  agent_qps: ["tenant_id", "project_id", "environment_id", "agent_id"],
  agent_online: ["tenant_id", "project_id", "environment_id", "agent_id"],
  task_total: ["tenant_id", "project_id", "environment_id", "agent_id", "status"],
  task_duration_ms: ["tenant_id", "project_id", "environment_id", "agent_id"],
};

/**
 * 高基数标签黑名单（M3-2 / O-11）。
 *
 * 这些属性**可以**出现在 span 属性与日志行里（那是有界的），
 * 但**绝不能**出现在指标标签里（那会把序列数乘成 QPS 的量级）。
 */
export const FORBIDDEN_METRIC_LABELS: readonly string[] = [
  "trace_id",
  "span_id",
  "request_id",
  "user_id",
  "email",
  "ip",
  "user_agent",
  "caller_id",
];

/** 指标的量纲：决定 Prometheus 侧的取值语义。 */
export type MetricValueKind = "counter" | "gauge" | "histogram";

/** 每个指标的量纲分类（`docs/platform/observability.md` §4 的"类型"列）。 */
export const METRIC_VALUE_KINDS: Readonly<Record<PlatformMetric, MetricValueKind>> = {
  agent_call_total: "counter",
  agent_call_duration_ms: "histogram",
  agent_errors_total: "counter",
  agent_inflight: "gauge",
  agent_qps: "gauge",
  agent_online: "gauge",
  task_total: "counter",
  task_duration_ms: "histogram",
};

/**
 * 每个指标在 Prometheus 里的**基础序列名**。
 *
 * 直方图在 Prometheus 里落地成 `_bucket` / `_sum` / `_count` 三条序列，
 * 基础名本身**不存在**——所以这里记的是"去掉后缀后的名字"，
 * 由 `buildMetricQuery` 按量纲决定要不要加后缀。
 */
export const METRIC_PROM_SERIES: Readonly<Record<PlatformMetric, string>> = {
  agent_call_total: "agent_call_total",
  agent_call_duration_ms: "agent_call_duration_ms",
  agent_errors_total: "agent_errors_total",
  agent_inflight: "agent_inflight",
  agent_qps: "agent_qps",
  agent_online: "agent_online",
  task_total: "task_total",
  task_duration_ms: "task_duration_ms",
};

/** 查询作用域：平台强制注入的三元组（调用方**不可**传入）。 */
export interface MetricQueryScope {
  readonly tenant_id: string;
  readonly project_id: string;
  readonly agent_id: string;
}

/**
 * 判定一个字符串是不是目录内的指标名。
 *
 * 注意它**不做**大小写归一、不做前缀匹配——闭集就是闭集，
 * "`agent_call_total_v2`" 这种近似名必须被拒，否则调用方会以为自己
 * 查到了"带 v2 语义"的指标。
 */
export function isPlatformMetric(value: string): value is PlatformMetric {
  return (PLATFORM_METRICS as readonly string[]).includes(value);
}

/** 取某个指标的标签集（闭集全集）。 */
export function metricLabelSet(metric: PlatformMetric): readonly MetricLabel[] {
  return METRIC_LABEL_SETS[metric];
}

/**
 * 校验一组标签是否落在该指标的闭集内。
 *
 * 闭集外 → 抛错。这是**运行期**的兜底；真正的"闭集不被破坏"由
 * `buildMetricQuery` 的 `sum by (...)` 保证（直方图路径），
 * 而 counter / gauge 路径靠查询侧只带闭集内的标签 + 出参前剔除。
 */
export function assertMetricLabelSetClosed(
  metric: PlatformMetric,
  labels: readonly string[],
): void {
  const allowed = new Set<string>(METRIC_LABEL_SETS[metric]);
  const offenders = labels.filter((label) => !allowed.has(label));
  if (offenders.length > 0) {
    throw new Error(
      `指标 ${metric} 的标签集是闭集，标签 ${offenders.join("、")} 不在闭集内` +
        `（允许：${METRIC_LABEL_SETS[metric].join("、")}）`,
    );
  }
}

/**
 * 出参前剔除闭集外的标签。
 *
 * Prometheus 会自动带上 `__name__` / `job` / `instance` 这些**它自己的**维度，
 * 它们不是平台的指标标签，不应该出现在契约响应里。
 */
export function scrubMetricLabels(
  metric: PlatformMetric,
  labels: Readonly<Record<string, string>>,
): Record<string, string> {
  const allowed = new Set<string>(METRIC_LABEL_SETS[metric]);
  const scrubbed: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels)) {
    if (allowed.has(key)) {
      scrubbed[key] = value;
    }
  }
  return scrubbed;
}

/**
 * 转义 PromQL 的字符串字面量。
 *
 * PromQL 的字符串用双引号，里面的 `\` 与 `"` 必须转义。
 * 租户 / 项目 / 智能体 id 都是平台自己生成的（字符集受控），但**注入的是
 * 表达式**，多一层转义没有成本，少一层就是一条注入路径。
 */
function escapePromLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** 秒 → Prometheus 时长字面量（与告警侧 `toPromDuration` 同规则）。 */
function toPromDuration(seconds: number): string {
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
 * 生成查询表达式（**平台生成**，调用方不可自定义）。
 *
 * 三条硬约束在这里落地：
 *   - O-24：**强制注入** `tenant_id` / `project_id` / `agent_id` 三个标签匹配；
 *   - O-26：时间范围与 `step_sec` 由平台限幅（调用方不能要求全量扫描）；
 *   - M3-2 / O-10：直方图路径用 `sum by (...)` 把标签收敛到闭集。
 *
 * 直方图取 **p99**（`histogram_quantile(0.99, …)`）而不是原始桶：
 *   - 原始桶带 `le` 标签，会**破坏标签闭集**；
 *   - p99 与平台自身的 `p99_latency_ms` 能力**语义一致**（C-29：
 *     同名语义在所有租户里必须是同一套）。
 */
export function buildMetricQuery(
  metric: PlatformMetric,
  scope: MetricQueryScope,
  windowSec: number,
): string {
  if (!isPlatformMetric(metric)) {
    throw new Error(`未知指标名：${String(metric)}`);
  }
  const matcher = [
    `tenant_id="${escapePromLabel(scope.tenant_id)}"`,
    `project_id="${escapePromLabel(scope.project_id)}"`,
    `agent_id="${escapePromLabel(scope.agent_id)}"`,
  ].join(",");

  if (METRIC_VALUE_KINDS[metric] !== "histogram") {
    return `${METRIC_PROM_SERIES[metric]}{${matcher}}`;
  }

  const by = ["le", ...METRIC_LABEL_SETS[metric]].join(",");
  const duration = toPromDuration(windowSec);
  return (
    `histogram_quantile(0.99, sum by (${by}) ` +
    `(rate(${METRIC_PROM_SERIES[metric]}_bucket{${matcher}}[${duration}])))`
  );
}

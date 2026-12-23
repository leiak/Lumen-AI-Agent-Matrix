/**
 * Prometheus 区间查询客户端（基础设施层）。
 *
 * 契约依据：
 *   - `docs/platform/observability.md` §8（O-23：对外只通过平台 `metric_query` 服务，
 *     **不**把 Prometheus 的查询端点直接暴露给租户）；
 *   - `docs/operations/config-env.md` §6（`PROMETHEUS_QUERY_URL` /
 *     `PROMETHEUS_QUERY_TIMEOUT_MS`）。
 *
 * ## 为什么这个客户端**必须**检查 `status`
 *
 * Prometheus 的 HTTP 状态与响应体的 `status` 是**两回事**：表达式写错时它会返回
 * **HTTP 200** + `{"status":"error","errorType":"bad_data"}`。
 * 只看 HTTP 状态的话，这次查询会被当成"**这个智能体没有指标**"——
 * 一个完全正常的**假空**。这是观测系统里最贵的一种错：
 * 页面显示"无数据"，没人知道后端其实报错了。
 *
 * 所以这里：**HTTP 非 2xx → 50002**、**`status != "success"` → 50002**，
 * 两条路都归到"依赖不可用"，让调用方知道"是查不到"而不是"没有数据"。
 *
 * ## 错误详情里为什么**不写**表达式原文
 *
 * 表达式里有 `tenant_id` / `project_id` / `agent_id`。它们不是密钥，但错误消息会
 * 进日志、进错误包络（ES-61：敏感值不得出现在错误详情里），
 * 而标签值属于**租户数据**。所以错误里只说"查询失败"，不带表达式。
 *
 * 本文件属于 `infrastructure` 层：允许碰外部系统。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import type {
  MetricQueryPort,
  MetricRangeQuery,
  MetricSeries,
} from "../../application/observability/metric-query.usecase";

/** 可注入的 fetch（测试用假实现替换它）。 */
export type PrometheusFetchLike = (
  url: string,
  init?: { readonly signal?: AbortSignal },
) => Promise<{
  readonly status: number;
  readonly ok: boolean;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
  readonly body: unknown;
}>;

/** 客户端可调参数。 */
export interface PrometheusMetricQueryOptions {
  /** Prometheus 基地址（配置项 `PROMETHEUS_QUERY_URL`）。 */
  readonly baseUrl: string;
  /** 查询超时（毫秒；配置项 `PROMETHEUS_QUERY_TIMEOUT_MS`）。 */
  readonly timeoutMs: number;
  /** 注入的 fetch；缺省用 Node 内置的全局 `fetch`。 */
  readonly fetchImpl?: PrometheusFetchLike;
}

interface PrometheusSeries {
  readonly metric?: unknown;
  readonly values?: unknown;
}

interface PrometheusMatrixPayload {
  readonly status?: unknown;
  readonly data?: {
    readonly resultType?: unknown;
    readonly result?: unknown;
  };
}

const defaultFetch: PrometheusFetchLike = async (url, init) =>
  fetch(url, { method: "GET", ...(init?.signal ? { signal: init.signal } : {}) });

/**
 * Prometheus `query_range` 客户端。
 *
 * 只做一件事：**把平台的区间查询请求翻译成 Prometheus 的 HTTP 调用**，
 * 并把响应翻译回 `MetricSeries[]`。任何**业务**判断（租户过滤、标签闭集）
 * 都在用例层——这里不做。
 */
export class PrometheusMetricQuery implements MetricQueryPort {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: PrometheusFetchLike;

  constructor(options: PrometheusMetricQueryOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? defaultFetch;
  }

  async queryRange(query: MetricRangeQuery): Promise<readonly MetricSeries[]> {
    const url = new URL(`${this.baseUrl}/api/v1/query_range`);
    url.searchParams.set("query", query.expr);
    url.searchParams.set("start", query.range_start);
    url.searchParams.set("end", query.range_end);
    url.searchParams.set("step", String(query.step_sec));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Awaited<ReturnType<PrometheusFetchLike>>;
    try {
      response = await this.fetchImpl(url.toString(), { signal: controller.signal });
    } catch (error) {
      // 网络异常 / 超时：统一映射成"依赖不可用"，且**不带**表达式原文。
      void error;
      throw new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "指标后端不可用", {
        reason: "查询指标后端失败",
      });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      throw new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "指标后端不可用", {
        reason: "指标后端返回非 2xx 状态",
        upstream_status: response.status,
      });
    }

    let payload: PrometheusMatrixPayload;
    try {
      payload = JSON.parse(await response.text()) as PrometheusMatrixPayload;
    } catch {
      throw new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "指标后端响应不可解析", {
        reason: "指标后端返回的不是合法 JSON",
      });
    }

    // **必须**检查响应体的 `status`：表达式写错时 Prometheus 依然返回 HTTP 200。
    if (payload.status !== "success") {
      throw new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "指标后端返回失败状态", {
        reason: "指标后端返回 status != success",
      });
    }

    const result = payload.data?.result;
    if (!Array.isArray(result)) {
      return [];
    }

    return result.map((item) => toSeries(item as PrometheusSeries));
  }
}

/** Prometheus 的一行结果 → 平台序列。 */
function toSeries(item: PrometheusSeries): MetricSeries {
  const labels = normalizeLabels(item.metric);
  const points = normalizePoints(item.values);
  return {
    metric: labels["__name__"] ?? "",
    labels,
    points,
  };
}

/** 标签对象 → 字符串字典（非法项丢弃）。 */
function normalizeLabels(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null) {
    return {};
  }
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string") {
      labels[key] = value;
    } else if (typeof value === "number" || typeof value === "boolean") {
      labels[key] = String(value);
    }
  }
  return labels;
}

/**
 * 采样点数组 → 平台采样点（非法值丢弃，`NaN` 不进上层）。
 *
 * Prometheus 的 matrix 结果里，每个采样点是**二元数组** `[ts, "value"]`：
 * `ts` 是**秒**（可以是小数），`value` 是**字符串**形式的数字
 * （可能是 `"NaN"`、`"+Inf"`）。所以这里既不能用对象取值，
 * 也不能直接把字符串当数字用——`Number("NaN")` 会得到 `NaN`，
 * 而 `Number("")` 会得到 `0`（**静默变成一个假的零值**）。
 */
function normalizePoints(raw: unknown): readonly { ts: string; value: number }[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const points: { ts: string; value: number }[] = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length < 2) {
      continue;
    }
    const tsSeconds = Number(entry[0]);
    const value = Number(entry[1]);
    // `Number("")` 是 `0`——空串会**静默变成一个假的零值**，
    // 所以先把"空"这个形态挡掉，再谈有限性。
    if (typeof entry[1] === "string" && entry[1].trim() === "") {
      continue;
    }
    if (!Number.isFinite(tsSeconds) || !Number.isFinite(value)) {
      continue;
    }
    points.push({ ts: new Date(tsSeconds * 1000).toISOString(), value });
  }
  return points;
}

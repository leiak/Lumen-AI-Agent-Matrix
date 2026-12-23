/**
 * Loki 日志查询客户端（基础设施层）。
 *
 * 契约依据：
 *   - `docs/platform/observability.md` §8（O-23：对外只通过平台查询服务，
 *     **不**把 Loki 的查询端点直接暴露给租户）；
 *   - `docs/operations/config-env.md` §6（`LOKI_URL` / `LOKI_TENANT_ID` /
 *     `LOKI_QUERY_TIMEOUT_MS` / `LOKI_QUERY_MAX_LIMIT`）。
 *
 * ## 为什么必须带 `categorize-labels`
 *
 * Loki 的 `query_range` 默认把**结构化元数据合并进** `stream`——于是
 * `agentvisor_level` / `agentvisor_trace_id` 这些**高维**属性会变成**索引标签**，
 * stream 基数随属性维度爆炸（ADR-0011 §3 决策 7 只允许 4 个索引标签）。
 *
 * 带 `X-Loki-Response-Encoding-Flags: categorize-labels` 之后：
 * `stream` 只剩索引标签，元数据落在每个 value 的**第三个元素**
 * `{"structuredMetadata": {...}}` 里。这正是平台需要的形态。
 *
 * ## 为什么必须检查响应体的 `status`
 *
 * 和 Prometheus 一样：查询写错时 Loki 会返回 **HTTP 200** + `{"status":"error"}`。
 * 只看 HTTP 状态的话，这次查询会被当成"这个智能体没有日志"——一个**假空**。
 * 所以这里：HTTP 非 2xx → 50002、`status != "success"` → 50002。
 *
 * ## 错误详情里为什么**不写**查询原文
 *
 * 查询串里有 `tenant_id` / `project_id` / `agent_id`。它们不是密钥，但错误消息会
 * 进日志、进错误包络（ES-61：敏感值不得出现在错误详情里），而标签值属于
 * **租户数据**。所以错误里只说"查询失败"，不带查询串。
 *
 * 本文件属于 `infrastructure` 层：允许碰外部系统。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import type {
  LogCountQuery,
  LogQueryPort,
  LogRangeQuery,
  RawLogEntry,
} from "../../application/observability/log-query.usecase";
import { LOKI_INDEX_LABEL_KEYS } from "../../domain/observability/log-catalog";

/** 可注入的 fetch（测试用假实现替换它）。 */
export type LokiFetchLike = (
  url: string,
  init?: { readonly signal?: AbortSignal; readonly headers?: Record<string, string> },
) => Promise<{
  readonly status: number;
  readonly ok: boolean;
  text(): Promise<string>;
}>;

/** 客户端可调参数。 */
export interface LokiLogQueryOptions {
  /** Loki 基地址（配置项 `LOKI_URL`）。 */
  readonly baseUrl: string;
  /** 租户标识（配置项 `LOKI_TENANT_ID`）。 */
  readonly tenantId: string;
  /** 查询超时（毫秒；配置项 `LOKI_QUERY_TIMEOUT_MS`）。 */
  readonly timeoutMs: number;
  /** 注入的 fetch；缺省用 Node 内置的全局 `fetch`。 */
  readonly fetchImpl?: LokiFetchLike;
}

interface LokiStreamPayload {
  readonly stream?: unknown;
  readonly values?: unknown;
}

interface LokiPayload {
  readonly status?: unknown;
  readonly data?: {
    readonly result?: unknown;
  };
}

const defaultFetch: LokiFetchLike = async (url, init) => {
  const response = await fetch(url, {
    method: "GET",
    ...(init?.headers ? { headers: init.headers } : {}),
    ...(init?.signal ? { signal: init.signal } : {}),
  });
  return {
    status: response.status,
    ok: response.ok,
    text: () => response.text(),
  };
};

/**
 * Loki 查询客户端。
 *
 * 只做一件事：**把平台的日志查询请求翻译成 Loki 的 HTTP 调用**，
 * 并把响应翻译回 `RawLogEntry[]`。任何**业务**判断（租户过滤、能力白名单、
 * 脱敏）都在用例层——这里不做。
 */
export class LokiLogQuery implements LogQueryPort {
  private readonly baseUrl: string;
  private readonly tenantId: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: LokiFetchLike;

  constructor(options: LokiLogQueryOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.tenantId = options.tenantId;
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? defaultFetch;
  }

  async queryRange(query: LogRangeQuery): Promise<readonly RawLogEntry[]> {
    const url = new URL(`${this.baseUrl}/loki/api/v1/query_range`);
    url.searchParams.set("query", query.selector);
    url.searchParams.set("start", query.range_start);
    url.searchParams.set("end", query.range_end);
    url.searchParams.set("limit", String(query.limit));
    // 显式指定倒序：平台的分页窗口是"最新的 N 条"。
    url.searchParams.set("direction", "backward");

    const payload = await this.request(url);

    const result = payload.data?.result;
    if (!Array.isArray(result)) {
      return [];
    }

    const entries: RawLogEntry[] = [];
    for (const item of result as LokiStreamPayload[]) {
      entries.push(...toEntries(item));
    }
    return entries;
  }

  async countEntries(query: LogCountQuery): Promise<number> {
    const durationSec = rangeDurationSec(query.range_start, query.range_end);
    const expr = `sum(count_over_time(${query.selector} [${durationSec}s]))`;

    const url = new URL(`${this.baseUrl}/loki/api/v1/query`);
    url.searchParams.set("query", expr);
    url.searchParams.set("time", query.range_end);

    const payload = await this.request(url);

    const result = payload.data?.result;
    if (!Array.isArray(result) || result.length === 0) {
      return 0;
    }
    const first = result[0] as { readonly value?: unknown };
    if (!Array.isArray(first.value) || first.value.length < 2) {
      return 0;
    }
    const count = Number(first.value[1]);
    return Number.isFinite(count) && count >= 0 ? count : 0;
  }

  /**
   * 发起查询并把响应翻译成载荷。
   *
   * 两条错误路径都归到"依赖不可用"（50002）：HTTP 非 2xx、响应体 `status`
   * 不是 `success`、响应不可解析、网络异常、超时。
   */
  private async request(url: URL): Promise<LokiPayload> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Awaited<ReturnType<LokiFetchLike>>;
    try {
      response = await this.fetchImpl(url.toString(), {
        signal: controller.signal,
        headers: {
          "X-Scope-OrgID": this.tenantId,
          "X-Loki-Response-Encoding-Flags": "categorize-labels",
        },
      });
    } catch {
      // 网络异常 / 超时：统一映射成"依赖不可用"，且**不带**查询原文。
      throw new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "日志后端不可用", {
        reason: "查询日志后端失败",
      });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      throw new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "日志后端不可用", {
        reason: "日志后端返回非 2xx 状态",
        upstream_status: response.status,
      });
    }

    let payload: LokiPayload;
    try {
      payload = JSON.parse(await response.text()) as LokiPayload;
    } catch {
      throw new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "日志后端响应不可解析", {
        reason: "日志后端返回的不是合法 JSON",
      });
    }

    // **必须**检查响应体的 `status`：查询写错时 Loki 依然返回 HTTP 200。
    if (payload.status !== "success") {
      throw new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "日志后端返回失败状态", {
        reason: "日志后端返回 status != success",
      });
    }

    return payload;
  }
}

/**
 * 一个 stream → 若干条日志条目。
 *
 * 两种形态都支持：
 *   - 带 `categorize-labels`：元数据在 value 的第三个元素里；
 *   - 不带（元数据被合并进 `stream`）：从 `stream` 里把**非索引标签**的键
 *     当作元数据取回来——否则后端改了编码方式，平台就静默丢掉级别与 trace。
 */
function toEntries(item: LokiStreamPayload): RawLogEntry[] {
  const streamLabels = normalizeLabels(item.stream);
  const values = item.values;
  if (!Array.isArray(values)) {
    return [];
  }

  const entries: RawLogEntry[] = [];
  for (const raw of values) {
    if (!Array.isArray(raw) || raw.length < 2) {
      continue;
    }
    const timestamp = toIsoTimestamp(raw[0]);
    if (timestamp === undefined) {
      continue;
    }
    const line = typeof raw[1] === "string" ? raw[1] : "";
    const attributes = extractAttributes(raw[2], streamLabels);
    entries.push({ timestamp, line, labels: streamLabels, attributes });
  }
  return entries;
}

/**
 * 取一条日志的结构化元数据。
 *
 * 第三个元素形如 `{"structuredMetadata": {...}}`；没有它就退回从 `stream` 里
 * 挑出**非索引标签**的键（后端没按 categorize-labels 编码时的兜底）。
 */
function extractAttributes(
  third: unknown,
  streamLabels: Record<string, string>,
): Record<string, string> {
  if (typeof third === "object" && third !== null) {
    const container = third as { readonly structuredMetadata?: unknown };
    const metadata = normalizeLabels(container.structuredMetadata);
    if (Object.keys(metadata).length > 0) {
      return metadata;
    }
    // 第三个元素本身就直接是元数据字典（Loki 的另一种编码）。
    return normalizeLabels(third);
  }
  const fallback: Record<string, string> = {};
  const indexKeys = new Set<string>(Object.values(LOKI_INDEX_LABEL_KEYS));
  for (const [key, value] of Object.entries(streamLabels)) {
    if (!indexKeys.has(key)) {
      fallback[key] = value;
    }
  }
  return fallback;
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
 * Loki 的纳秒时间戳 → ISO 8601。
 *
 * Loki 的时间戳是**纳秒**（19 位），不是秒也不是毫秒——按秒解会把时间
 * 放大一百万倍。非法值返回 `undefined`，让这一条被丢掉，而不是带着
 * 一个假时间进结果。
 */
function toIsoTimestamp(raw: unknown): string | undefined {
  if (typeof raw !== "string" && typeof raw !== "number") {
    return undefined;
  }
  const text = String(raw);
  if (!/^-?\d+$/.test(text)) {
    return undefined;
  }
  const ns = Number(text);
  if (!Number.isFinite(ns)) {
    return undefined;
  }
  const ms = Math.floor(ns / 1_000_000);
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) {
    return undefined;
  }
  return date.toISOString();
}

/**
 * 时间范围跨度（秒）。
 *
 * 跨度至少 1 秒：Loki 的 `[0s]` 会被当成非法区间。
 */
function rangeDurationSec(rangeStart: string, rangeEnd: string): number {
  const startMs = Date.parse(rangeStart);
  const endMs = Date.parse(rangeEnd);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    return 1;
  }
  const seconds = Math.floor((endMs - startMs) / 1000);
  return seconds < 1 ? 1 : seconds;
}

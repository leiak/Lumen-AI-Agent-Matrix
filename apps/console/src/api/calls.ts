/**
 * 调用记录与调用链路的端点与类型。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `listCalls` / `getCallTrace` 与
 * `CallRecord` / `CallTrace` 两个 schema，
 * 以及 `docs/platform/console-views.md` §7（V-05 调用记录 / V-05b 调用链路）。
 *
 * ## 两条路径的形态不同，这是契约规定而不是实现偏好
 *
 * | 端点             | 路径                              | 类型 |
 * | ---------------- | --------------------------------- | ---- |
 * | `listCalls`      | `/v1/projects/{project_id}/calls` | B 类 |
 * | `getCallTrace`   | `/v1/calls/{trace_id}`            | C 类 |
 *
 * C 类路径**不带** `project_id`：调用方手里只有 `trace_id`，归属项目由服务端
 * **反查**（冲突台账 C-32 / AI-02）。前端因此**不能**自造
 * `/v1/projects/{id}/calls/{trace_id}` —— 那个端点在契约里不存在，
 * 调它只会拿到 404。
 *
 * ## 可选字段为什么是 `?`
 *
 * 与 `api/agents.ts` 同理：后端对"未定义的字段"是**整个键不出现**，
 * 不是出现一个 `null`（契约里也没有任何字段写 `nullable: true`）。
 * 所以前端用"键是否存在"判断缺失，**不能**用 `?? 默认值`——
 * 那会把"没有这个数据"和"数据是空"混成一谈（CV-06）。
 */
import type { ApiClient } from "./client";
import type { Page } from "./page";

/** 调用类型（openapi `CallRecord.call_kind` 的闭集）。 */
export type CallKind = "invoke" | "stream" | "async" | "debug" | "orchestration";

/** 调用结果（openapi `CallRecord.result` 的闭集）。 */
export type CallOutcome =
  "success" | "biz_error" | "timeout" | "rejected" | "adapter_error" | "platform_error";

export interface CallRecord {
  readonly id: string;
  readonly trace_id: string;
  readonly request_id?: string;
  readonly project_id?: string;
  readonly environment_id?: string;
  readonly deployment_id?: string;
  readonly agent_id?: string;
  readonly version_id?: string;
  readonly capability?: string;
  readonly caller_id?: string;
  readonly call_kind: CallKind;
  readonly result: CallOutcome;
  /** 智能体侧业务码；`0` 表示成功。与 `http_status` **不是**一回事（CV-20）。 */
  readonly biz_code?: number;
  /** HTTP 状态码。与 `biz_code` **必须分列**（CV-20）。 */
  readonly http_status?: number;
  readonly duration_ms?: number;
  /** 灰度命中的权重值。 */
  readonly hit_weight?: number;
  readonly error_message?: string;
  readonly started_at: string;
  readonly finished_at?: string;
}

/**
 * 调用链里的一段（openapi `CallTrace.spans[]`）。
 *
 * **CV-21a**：`span_id` 是**平台自己的调用记录 id**（`call_…` 形态），
 * **不是** W3C 的 16 位十六进制 span id——平台进程当前没有接入 OTel tracer
 * provider，落库的调用记录里也就没有真实 span id。
 *
 * 因此这里渲染的是"平台自己记录的调用序列"，不是完整的分布式链路。
 * 前端**不得**因为 `span_id` 不是 16 位十六进制就报错或丢弃该跨度。
 */
export interface CallTraceSpan {
  readonly span_id: string;
  readonly parent_span_id?: string;
  readonly name?: string;
  readonly service?: string;
  readonly agent_id?: string;
  readonly capability?: string;
  readonly start_time?: string;
  readonly duration_ms?: number;
  readonly status?: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
}

export interface CallTrace {
  readonly trace_id: string;
  readonly spans: readonly CallTraceSpan[];
}

export interface CallListQuery {
  page?: number;
  page_size?: number;
  agent_id?: string;
  capability?: string;
  result?: CallOutcome;
  call_kind?: CallKind;
  range_start?: string;
  range_end?: string;
}

/**
 * 列出调用记录。
 *
 * **筛选在服务端**（CV-05）：前端只把条件翻译成查询参数，
 * 绝不拉全量再本地过滤——否则"筛选后为空"和"项目本来就没有"会变成同一个画面。
 */
export async function listCalls(
  client: ApiClient,
  projectId: string,
  query: CallListQuery = {},
  signal?: AbortSignal,
): Promise<Page<CallRecord>> {
  return client.request<Page<CallRecord>>(`/v1/projects/${projectId}/calls`, {
    query: { ...query },
    signal,
  });
}

/**
 * 取调用链路详情。
 *
 * 路径里**没有** `project_id`（C 类路径，见本文件头）。
 */
export async function getCallTrace(
  client: ApiClient,
  traceId: string,
  signal?: AbortSignal,
): Promise<CallTrace> {
  return client.request<CallTrace>(`/v1/calls/${traceId}`, { signal });
}

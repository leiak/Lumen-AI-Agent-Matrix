/**
 * 调用记录（`call_records`）的**持久化端口**（Port）。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `call_records` 表（列集与 CHECK 约束）；
 *   - `docs/conflict-ledger.md` C-21 / C-22（补 `version_id` / `hit_weight` /
 *     `tenant_id`）、C-60（`call_kind='debug'` 不计入 SLA 指标）；
 *   - `docs/contracts/api-index.md` §4（`listCalls` / `getCall` 端点）。
 *
 * ## 强制约束（与其它仓储一致）
 *
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 禁止把请求 / 响应**全文**直接写进 `meta`（容量爆炸）。
 *
 * ## `result` 的取值是**闭集**
 *
 * DDL 上有 CHECK 约束，取值只有六种。应用层必须按语义落位——
 * 尤其是 `biz_error`：智能体侧 200 + 非 0 code（C-53）在平台上属于**业务错误**，
 * 不是平台错误，两者的 SLA 口径不同。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 调用类型（C-60：`debug` 不计入 SLA 指标）。 */
export type CallKind = "invoke" | "stream" | "async" | "debug" | "orchestration";

/** 调用结果（DDL CHECK 闭集）。 */
export type CallOutcome =
  "success" | "biz_error" | "timeout" | "rejected" | "adapter_error" | "platform_error";

/**
 * `call_kind` 的闭集（与 DDL 的 CHECK 约束逐字一致）。
 *
 * 接口层用它做**入参校验**（CT-31），用例层用它做**防御性断言**——
 * 两处引同一个常量，不会各写一份然后漂移。
 */
export const CALL_KINDS: readonly CallKind[] = [
  "invoke",
  "stream",
  "async",
  "debug",
  "orchestration",
];

/** `result` 的闭集（与 DDL 的 CHECK 约束逐字一致）。 */
export const CALL_OUTCOMES: readonly CallOutcome[] = [
  "success",
  "biz_error",
  "timeout",
  "rejected",
  "adapter_error",
  "platform_error",
];

/** 一条调用记录。 */
export interface CallRecordEntry {
  /** `call_<26 位 ULID>`。 */
  readonly call_id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  readonly environment_id: string;
  readonly deployment_id: string;
  readonly agent_id: string;
  /** C-22：命中的是哪个版本（灰度路由结果）。 */
  readonly version_id: string;
  readonly capability: string;
  /** 调用方（`ctx.subject`）；`invoker` 角色据此做数据范围过滤（C-45）。 */
  readonly caller_id: string | undefined;
  readonly call_kind: CallKind;
  readonly result: CallOutcome;
  /** 业务错误码（智能体侧 code）。 */
  readonly biz_code: number | undefined;
  readonly http_status: number | undefined;
  readonly duration_ms: number | undefined;
  /** C-21：被命中部署的原始权重。 */
  readonly hit_weight: number | undefined;
  readonly input_size: number | undefined;
  readonly output_size: number | undefined;
  readonly error_message: string | undefined;
  readonly trace_id: string;
  readonly request_id: string;
  readonly started_at: string;
  readonly finished_at: string | undefined;
  /** 结构化附加信息（**不放全文**）。 */
  readonly meta: Record<string, unknown>;
}

/**
 * 调用列表的过滤条件（`listCalls` 的查询参数）。
 *
 * `caller_id` 是**服务端**加的，不是客户端传的：RP-06 / C-45 规定
 * `invoker` 的 `call:read` 必须强制附加 `caller_id = ctx.subject`，
 * 且该条件**不可**被客户端参数覆盖（覆盖了就等于越权读别人的流水）。
 */
export interface CallRecordFilters {
  readonly agent_id?: string;
  readonly capability?: string;
  readonly result?: CallOutcome;
  readonly call_kind?: CallKind;
  /** 时间下界（含），ISO 8601。 */
  readonly range_start?: string;
  /** 时间上界（含），ISO 8601。 */
  readonly range_end?: string;
  /** 数据范围过滤：非空时只返回该调用方的记录（RP-06）。 */
  readonly caller_id?: string;
}

/** 调用列表的分页结果。 */
export interface CallRecordPage {
  readonly items: readonly CallRecordEntry[];
  readonly total: number;
}

/**
 * 调用链归属（AI-02：C 类路径 `/v1/calls/{trace_id}` 需要反查 `project_id`）。
 *
 * 与任务归属同理：**查不到**返回 `null`（= 404），**查到了但没权限**返回
 * `403 40001`——两者不能互相掩盖。
 */
export interface CallTraceScope {
  readonly trace_id: string;
  readonly project_id: string;
  readonly tenant_id: string;
}

/** 调用记录的持久化端口。 */
export interface CallRecordRepository {
  /** 写入一条调用记录。 */
  insert(ctx: RequestContext, entry: CallRecordEntry): Promise<void>;

  /**
   * 列出调用记录（分页）。
   *
   * 租户边界与项目边界都在 SQL 里收口：`tenant_id` 取自 `ctx`，
   * `project_id` 取自 `ctx.project_id`——调用方不能自己传项目 id。
   *
   * `filters.caller_id` 非空时**必须**落到 `WHERE caller_id = …`：
   * 这是 invoker 的数据范围边界（RP-06），漏掉它就是越权。
   */
  list(
    ctx: RequestContext,
    filters: CallRecordFilters,
    page: number,
    pageSize: number,
  ): Promise<CallRecordPage>;

  /**
   * 按 `trace_id` 列出全部调用记录（**同一条链路上的每一次调用**）。
   *
   * 按 `started_at` 升序返回——链路是时间序列，倒序展示会误导排障。
   */
  listByTraceId(ctx: RequestContext, traceId: string): Promise<readonly CallRecordEntry[]>;
}

/** 调用链归属反查端口（AI-02）。 */
export interface CallTraceScopeResolver {
  /** 反查调用链归属；本租户视野里查不到返回 `null`。 */
  resolveScope(ctx: RequestContext, traceId: string): Promise<CallTraceScope | null>;
}

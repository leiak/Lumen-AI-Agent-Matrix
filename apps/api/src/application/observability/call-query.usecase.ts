/**
 * 调用查询用例（观测读侧）：流水列表与调用链详情。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `listCalls` / `getCallTrace`；
 *   - `docs/contracts/api-index.md` §8 矩阵第 44 / 45 行；
 *   - `docs/security/roles-permissions.md` §5.1 Step 4（数据范围过滤）；
 *   - `docs/conflict-ledger.md` C-45（invoker 强制 `caller_id` 过滤）、
 *     C-60（`call_kind='debug'` 不计入 SLA 指标）；
 *   - `docs/domain/tenancy-isolation.md` §3（租户边界只来自 `ctx`）。
 *
 * ## 三条贯穿全部用例的规则
 *
 * ① **租户与项目边界来自 `ctx`，不是入参**（C-10）。
 *    命令对象里**没有** `project_id` 字段——调用方无法指定"看别的项目的流水"。
 *
 * ② **数据范围在服务端强制**（RP-06 / C-45）。
 *    客户端**不能**传 `caller_id`；是不是要按调用方过滤，由**平台**根据
 *    调用方的角色决定（见 `applyCallerScope`）。
 *
 * ③ **枚举是闭集**。
 *    `result` / `call_kind` 的取值来自 DDL 的 CHECK 约束；非法值在用例层
 *    就被拒，而不是一路沉到数据库报出调用方看不懂的错。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  CallKind,
  CallOutcome,
  CallRecordEntry,
  CallRecordFilters,
  CallRecordRepository,
  CallTraceScopeResolver,
} from "../runtime/call-record.repository";
import { CALL_KINDS, CALL_OUTCOMES } from "../runtime/call-record.repository";

/**
 * 一条调用记录的**响应视图**（openapi `CallRecord`）。
 *
 * 与落库的 `CallRecordEntry` 的差别只有两处：
 *   ① 落库键是 `call_id`，契约键是 `id`；
 *   ② **不含 `meta`**——`meta` 里可能有上游响应的截断原文，
 *      它不是契约字段，也不在 openapi 里，回显它等于扩了攻击面。
 */
export interface CallRecordView {
  readonly id: string;
  readonly trace_id: string;
  readonly request_id: string;
  readonly project_id: string;
  readonly environment_id: string;
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly version_id: string;
  readonly capability: string;
  readonly caller_id?: string;
  readonly call_kind: CallKind;
  readonly result: CallOutcome;
  readonly biz_code?: number;
  readonly http_status?: number;
  readonly duration_ms?: number;
  readonly hit_weight?: number;
  readonly error_message?: string;
  readonly started_at: string;
  readonly finished_at?: string;
}

/** 列表命令。 */
export interface ListCallsCommand {
  readonly filters: CallRecordFilters;
  readonly page: number;
  readonly page_size: number;
}

/** 列表结果（分页元数据与包络的 `PageMeta` 同形）。 */
export interface ListCallsResult {
  readonly items: readonly CallRecordView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/**
 * 调用链里的一段（openapi `CallTrace.spans[]`）。
 *
 * **这里的 `span_id` 是平台记录的调用 id**（`call_…`），不是 W3C 的 16 位十六进制
 * span id：平台进程当前**没有**接入 OTel SDK（没有 tracer provider），
 * 落库的调用记录里也就没有真实 span id。
 *
 * 所以本端点返回的是"**平台自己记录的调用**"，不是完整的分布式链路。
 * 真正的 W3C 链路闭合（M3-7）依赖接入 trace 后端（Tempo / Jaeger）后另行补齐——
 * 那时 `span_id` 才是真正的 span id。控制台渲染链路图用现在的形态已经够用。
 */
export interface CallTraceSpan {
  readonly span_id: string;
  readonly parent_span_id?: string;
  readonly name: string;
  readonly service: string;
  readonly agent_id?: string;
  readonly capability?: string;
  readonly start_time: string;
  readonly duration_ms?: number;
  readonly status?: string;
  readonly attributes?: Record<string, unknown>;
}

/** 调用链视图（openapi `CallTrace`）。 */
export interface CallTraceView {
  readonly trace_id: string;
  readonly spans: readonly CallTraceSpan[];
}

/**
 * 断言一个枚举值在闭集里。
 *
 * 闭集来自 DDL 的 CHECK 约束——这里**不是**第二套真源，而是把约束显式化，
 * 让非法值在用例层就被拒（而不是沉到数据库）。
 */
function assertClosedSet<T extends string>(
  value: T | undefined,
  allowed: readonly T[],
  field: string,
): void {
  if (value === undefined) {
    return;
  }
  if (!allowed.includes(value)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 取值非法`, {
      field,
      reason: `取值必须是 ${allowed.join(" / ")} 之一`,
    });
  }
}

/**
 * 施加数据范围过滤（RP-06 / C-45）。
 *
 * ## 判定规则：**持有 `invoker` 角色就按调用方过滤**
 *
 * 角色是**可叠加**的（roles-permissions §5.1 Step 1），所以"同时是
 * `developer` 和 `invoker`"是有意义的组合。规则选的是 **fail-closed**
 * 那一侧：只要持有 `invoker`，就强制 `caller_id = ctx.subject`。
 *
 * 理由：数据范围是**读取限制**，放宽它的代价（泄露别人的调用流水）
 * 远大于收紧它的代价（管理者想看全量时，改用一个不带 `invoker` 的账号即可）。
 * 规则 OQ-06 要求"保守默认（fail-closed 优先）"，这里就是它的落点。
 *
 * ## 客户端不能覆盖
 *
 * `filters.caller_id` 即使被传进来也会被这里**覆盖**成 `ctx.subject`——
 * 否则调用方传一个别人的 id 就能读别人的流水。
 */
function applyCallerScope(filters: CallRecordFilters, ctx: RequestContext): CallRecordFilters {
  if (!ctx.roles.includes("invoker")) {
    return { ...filters, caller_id: undefined };
  }
  return { ...filters, caller_id: ctx.subject };
}

/** 列出调用流水。 */
export class ListCallsUseCase {
  constructor(private readonly calls: CallRecordRepository) {}

  async execute(command: ListCallsCommand, ctx: RequestContext): Promise<ListCallsResult> {
    assertClosedSet(command.filters.result, CALL_OUTCOMES, "result");
    assertClosedSet(command.filters.call_kind, CALL_KINDS, "call_kind");

    const filters = applyCallerScope(command.filters, ctx);
    const page = await this.calls.list(ctx, filters, command.page, command.page_size);

    return {
      items: page.items.map(toCallRecordView),
      page: command.page,
      page_size: command.page_size,
      total: page.total,
      has_next: command.page * command.page_size < page.total,
    };
  }
}

/** 查询一条调用链的详情。 */
export class GetCallTraceUseCase {
  constructor(
    private readonly calls: CallRecordRepository,
    private readonly scopes: CallTraceScopeResolver,
  ) {}

  /**
   * @throws PlatformError `10004 NOT_FOUND`（404）——本租户视野里没有这条链路。
   *
   * **查不到就是 404，不是 403**（AI-02）：反查查不到意味着这条链路
   * "与本调用方无关"（真的没有，或者属于别的租户——对调用方是同一件事）。
   * 反查到了但调用方在归属项目里没角色，才是 `403 40001`——那一步由
   * 鉴权链路（`AuthGuard` → `AuthorizationService`）在反查**之后**完成。
   */
  async execute(
    command: { readonly trace_id: string },
    ctx: RequestContext,
  ): Promise<CallTraceView> {
    const scope = await this.scopes.resolveScope(ctx, command.trace_id);
    if (scope === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "调用链不存在", {
        trace_id: command.trace_id,
      });
    }

    const records = await this.calls.listByTraceId(ctx, command.trace_id);
    const spans = [...records]
      .sort((left, right) => left.started_at.localeCompare(right.started_at))
      .map((record) => toSpan(record));

    return { trace_id: command.trace_id, spans };
  }
}

/** 落库记录 → 响应视图。 */
function toCallRecordView(record: CallRecordEntry): CallRecordView {
  return {
    id: record.call_id,
    trace_id: record.trace_id,
    request_id: record.request_id,
    project_id: record.project_id,
    environment_id: record.environment_id,
    deployment_id: record.deployment_id,
    agent_id: record.agent_id,
    version_id: record.version_id,
    capability: record.capability,
    caller_id: record.caller_id,
    call_kind: record.call_kind,
    result: record.result,
    biz_code: record.biz_code,
    http_status: record.http_status,
    duration_ms: record.duration_ms,
    hit_weight: record.hit_weight,
    error_message: record.error_message,
    started_at: record.started_at,
    finished_at: record.finished_at,
  };
}

/** 落库记录 → 调用链里的一段。 */
function toSpan(record: CallRecordEntry): CallTraceSpan {
  return {
    span_id: record.call_id,
    name: record.capability,
    service: "platform",
    agent_id: record.agent_id,
    capability: record.capability,
    start_time: record.started_at,
    duration_ms: record.duration_ms,
    status: record.result,
    attributes: { call_kind: record.call_kind },
  };
}

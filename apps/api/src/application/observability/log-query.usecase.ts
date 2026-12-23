/**
 * 日志查询用例（应用层）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `getAgentLogs`
 *     （`GET /v1/projects/{project_id}/agents/{agent_id}/logs`）；
 *   - `docs/platform/observability.md` §8（O-24 强制注入租户过滤、O-27 跨租户
 *     数据在结果侧剔除、O-29 返回内容已脱敏）、§5（O-12 能力白名单裁剪）；
 *   - `docs/security/data-retention-and-masking.md` §3（M-01 ~ M-06 完全替换、
 *     M-11 `secret_ref` 部分打码）、§3.3（DM-08 / DM-09）；
 *   - C-10（作用域来自 `ctx`，不是入参）、C-17（offset 分页：page 从 1 起）。
 *
 * ## 边界来自 `ctx`，不是入参（C-10）
 *
 * 命令对象里**没有** `tenant_id` / `project_id`——它们只能来自 `ctx`，
 * 调用方无法把查询指到别的租户或别的项目去。
 *
 * ## 隔离是**两段**的（注入 + 剔除）
 *
 * 第一段：选择器里强制注入 `tenant_id` / `project_id` / `agent_id` 三个索引标签。
 * 第二段：结果回来之后按返回条目**自带的**标签再剔一遍——标签缺失或与 `ctx`
 * 不符的条目**整条丢弃**。
 *
 * 只做第一段是不够的：注入保证的是"我**请求**的是我的数据"，但**后端返回
 * 什么**是后端说了算。只要后端有**任何一条路径**返回了别人的数据，注入就
 * 形同虚设——而这类问题在只测注入的单测里是**绿的**。
 *
 * ## 分页为什么这么绕
 *
 * Loki 的区间查询只有 `limit`，**没有** offset——它给的是"最新的 N 条"。
 * 而平台对外是 **offset 分页**（C-17）。所以这里的做法是：
 * 取回 `page × page_size + 1` 条（多一条用来判断还有没有下一页），
 * 在内存里按时间**全局**排序后按 offset 切窗。
 *
 * 代价是明确的：翻页深度受后端 `limit` 上限约束（`LOKI_QUERY_MAX_LIMIT`），
 * 超深翻页会返回空页而不是错误——这是**已知边界**，写在这里而不是假装它不存在。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器、不含 HTTP 客户端。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AgentProjectScopeRepository } from "../health/agent-project-scope.repository";
import {
  LOG_ATTRIBUTE_KEYS,
  LOKI_INDEX_LABEL_KEYS,
  buildLogQuery,
  maskLogAttributes,
  maskLogText,
  normalizeLogLevel,
  type LogLevel,
} from "../../domain/observability/log-catalog";

/** 后端返回的**原始**日志条目（基础设施层的形状）。 */
export interface RawLogEntry {
  /** ISO 8601 时间戳。 */
  readonly timestamp: string;
  /** 日志正文。 */
  readonly line: string;
  /** 索引标签（Loki 的 stream labels）。 */
  readonly labels: Record<string, string>;
  /** 结构化元数据（Loki 的 structured metadata）。 */
  readonly attributes: Record<string, string>;
}

/** 发给日志后端的区间查询请求。 */
export interface LogRangeQuery {
  /** 由平台生成的 LogQL（调用方**不可**自定义）。 */
  readonly selector: string;
  readonly range_start: string;
  readonly range_end: string;
  /** 取回条数（平台按分页位置算好）。 */
  readonly limit: number;
}

/** 发给日志后端的计数请求。 */
export interface LogCountQuery {
  readonly selector: string;
  readonly range_start: string;
  readonly range_end: string;
}

/**
 * 日志后端端口（Loki 的 `query_range` / `query`）。
 *
 * 应用层只认这个接口，不认 Loki——换后端只换基础设施层的实现。
 */
export interface LogQueryPort {
  queryRange(query: LogRangeQuery): Promise<readonly RawLogEntry[]>;
  countEntries(query: LogCountQuery): Promise<number>;
}

/**
 * 智能体能力白名单查询端口。
 *
 * 真源是 `agent_versions.manifest`（C-49），`capabilities` 表只是**派生索引**。
 * 平台在**日志查询侧**用它裁剪 `capability` 属性（O-12）——
 * 白名单之外的取值一律降级成 `unknown`，而不是原样透出。
 */
export interface AgentCapabilityScopeRepository {
  /**
   * 该智能体**已声明**的能力名清单。
   *
   * 实现必须带 `tenant_id` 条件（R-05）。
   */
  listDeclaredCapabilities(
    ctx: RequestContext,
    agentId: string,
    projectId: string,
  ): Promise<readonly string[]>;
}

/** 日志查询命令（不含租户与项目——它们来自 `ctx`）。 */
export interface GetAgentLogsCommand {
  readonly agent_id: string;
  readonly range_start: string;
  readonly range_end: string;
  readonly page: number;
  readonly page_size: number;
  readonly level?: string | undefined;
  readonly trace_id?: string | undefined;
}

/** 一条日志（openapi `LogEntry`）。可选字段**缺失时省略**，不塞 `null`。 */
export interface LogEntryView {
  readonly timestamp: string;
  readonly level?: LogLevel | undefined;
  readonly service: string;
  readonly trace_id?: string | undefined;
  readonly span_id?: string | undefined;
  readonly agent_id: string;
  readonly capability?: string | undefined;
  readonly event?: string | undefined;
  readonly message: string;
}

/** 日志查询结果（分页体）。 */
export interface GetAgentLogsResult {
  readonly items: readonly LogEntryView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 用例的运行时选项（全部来自配置，不硬编码）。 */
export interface GetAgentLogsOptions {
  /** 单次查询的最大时间跨度（秒）——O-26 的限幅值。 */
  readonly maxRangeSec: number;
  /** 单次查询的最大取回条数——后端 `limit` 上限。 */
  readonly maxLimit: number;
  /** 脱敏名单（`LOG_REDACT_FIELDS`）。 */
  readonly redactFields: readonly string[];
}

/** 能力值不在白名单里时的降级值（O-12）。 */
export const UNKNOWN_CAPABILITY = "unknown";

/**
 * 读取某个智能体的日志。
 *
 * 依赖：
 *   - `LogQueryPort`：日志后端（基础设施层实现）；
 *   - `AgentProjectScopeRepository`：智能体**是否属于本项目**——
 *     路径里有 `project_id` 和 `agent_id`，但"这个 agent 在这个项目里吗"
 *     是必须验证的事实，否则一个在本项目有 `agent:log_read` 权限的人，
 *     只要知道别的 `agent_id`，就能把别人的日志查出来；
 *   - `AgentCapabilityScopeRepository`：能力白名单（O-12）。
 */
export class GetAgentLogsUseCase {
  constructor(
    private readonly query: LogQueryPort,
    private readonly scope: AgentProjectScopeRepository,
    private readonly capabilities: AgentCapabilityScopeRepository,
    private readonly options: GetAgentLogsOptions,
  ) {}

  async execute(command: GetAgentLogsCommand, ctx: RequestContext): Promise<GetAgentLogsResult> {
    const rangeStartMs = Date.parse(command.range_start);
    const rangeEndMs = Date.parse(command.range_end);
    if (Number.isNaN(rangeStartMs) || Number.isNaN(rangeEndMs)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "时间范围非法", {
        field: "range_start",
        reason: "range_start 与 range_end 必须是 ISO 8601 时间戳",
      });
    }
    if (rangeStartMs >= rangeEndMs) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "时间范围非法", {
        field: "range_start",
        reason: "range_start 必须早于 range_end",
      });
    }
    if ((rangeEndMs - rangeStartMs) / 1000 > this.options.maxRangeSec) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "时间范围超出上限", {
        field: "range_end",
        reason: `单次查询的时间跨度不得超过 ${this.options.maxRangeSec} 秒`,
      });
    }

    // 级别是闭集——闭集外一律 400，不做大小写归一也不做前缀匹配。
    let level: LogLevel | undefined;
    if (command.level !== undefined && command.level !== "") {
      const normalized = normalizeLogLevel(command.level);
      if (normalized === undefined) {
        throw new PlatformError(ERROR_CODES.INVALID_PARAM, "日志级别非法", {
          field: "level",
          reason: "level 只能是 debug / info / warn / error",
        });
      }
      level = normalized;
    }

    // 智能体必须属于本项目——路径参数不构成授权。
    const exists = await this.scope.existsInProject(ctx, command.agent_id, ctx.project_id);
    if (!exists) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "智能体不存在于本项目", {
        resource_type: "agent",
        resource_id: command.agent_id,
      });
    }

    const selector = buildLogQuery(
      {
        tenant_id: ctx.tenant_id,
        project_id: ctx.project_id,
        agent_id: command.agent_id,
      },
      { level, trace_id: command.trace_id },
    );

    // 多取一条，用来判断还有没有下一页。
    const wanted = command.page * command.page_size + 1;
    const limit = Math.min(wanted, this.options.maxLimit);

    const raw = await this.query.queryRange({
      selector,
      range_start: command.range_start,
      range_end: command.range_end,
      limit,
    });

    // 纵深防御：结果侧再剔一次（O-27）。
    const scoped = raw.filter((entry) => belongsToScope(entry, ctx, command.agent_id));

    // 全局排序（不是按 stream 分组）——否则"最新一条"可能不是最新那条。
    scoped.sort(compareEntries);

    const offset = (command.page - 1) * command.page_size;
    const window = scoped.slice(offset, offset + command.page_size);

    const declared = await this.capabilities.listDeclaredCapabilities(
      ctx,
      command.agent_id,
      ctx.project_id,
    );

    const items = window.map((entry) => toView(entry, declared, this.options.redactFields));

    const total = await this.query.countEntries({
      selector,
      range_start: command.range_start,
      range_end: command.range_end,
    });

    return {
      items,
      page: command.page,
      page_size: command.page_size,
      total,
      has_next: scoped.length > offset + command.page_size,
    };
  }
}

/**
 * 判断一条日志条目是不是本作用域的。
 *
 * 规则（**缺一不可**）：
 *   - 租户标签**缺失** → 丢弃。没有标签就没有归属证明，不能因为"看起来
 *     没带别人的租户"就放行；
 *   - 租户 / 项目 / 智能体标签与 `ctx`（或命令里的 agent）不一致 → 丢弃。
 */
function belongsToScope(entry: RawLogEntry, ctx: RequestContext, agentId: string): boolean {
  const tenantId = entry.labels[LOKI_INDEX_LABEL_KEYS.tenant_id];
  if (tenantId === undefined || tenantId !== ctx.tenant_id) {
    return false;
  }
  const projectId = entry.labels[LOKI_INDEX_LABEL_KEYS.project_id];
  if (projectId === undefined || projectId !== ctx.project_id) {
    return false;
  }
  const entryAgentId = entry.labels[LOKI_INDEX_LABEL_KEYS.agent_id];
  if (entryAgentId === undefined || entryAgentId !== agentId) {
    return false;
  }
  return true;
}

/**
 * 条目排序：时间**倒序**（新的在前），时间相同时按服务名与正文升序。
 *
 * 需要确定的 tiebreak：Loki 的返回顺序在多个 stream 之间是不确定的，
 * 只按时间排序的话，同一毫秒的两条日志**顺序会飘**——
 * 翻页时同一条日志可能在两页里各出现一次。
 */
function compareEntries(left: RawLogEntry, right: RawLogEntry): number {
  const leftMs = Date.parse(left.timestamp);
  const rightMs = Date.parse(right.timestamp);
  if (leftMs !== rightMs) {
    return rightMs - leftMs;
  }
  const serviceOrder = (left.labels[LOKI_INDEX_LABEL_KEYS.service] ?? "").localeCompare(
    right.labels[LOKI_INDEX_LABEL_KEYS.service] ?? "",
  );
  if (serviceOrder !== 0) {
    return serviceOrder;
  }
  return left.line.localeCompare(right.line);
}

/**
 * 把原始条目映射成出参视图，并**在出参前**完成脱敏（O-29）。
 *
 * 脱敏发生在**映射之前**：平台返回给调用方的每一条内容都必须已经是脱敏后的，
 * 而不是"先返回再想办法"。所以这里的顺序不能调换。
 */
function toView(
  entry: RawLogEntry,
  declaredCapabilities: readonly string[],
  redactFields: readonly string[],
): LogEntryView {
  const attributes = maskLogAttributes(entry.attributes, redactFields);
  const capability = resolveCapability(
    attributes[LOG_ATTRIBUTE_KEYS.capability],
    declaredCapabilities,
  );
  const level = normalizeLogLevel(attributes[LOG_ATTRIBUTE_KEYS.level]);

  const view: {
    timestamp: string;
    level?: LogLevel;
    service: string;
    trace_id?: string;
    span_id?: string;
    agent_id: string;
    capability?: string;
    event?: string;
    message: string;
  } = {
    timestamp: entry.timestamp,
    service: entry.labels[LOKI_INDEX_LABEL_KEYS.service] ?? "",
    agent_id: entry.labels[LOKI_INDEX_LABEL_KEYS.agent_id] ?? "",
    message: maskLogText(entry.line, redactFields),
  };

  if (level !== undefined) {
    view.level = level;
  }
  const traceId = attributes[LOG_ATTRIBUTE_KEYS.trace_id];
  if (traceId !== undefined && traceId !== "") {
    view.trace_id = traceId;
  }
  const spanId = attributes[LOG_ATTRIBUTE_KEYS.span_id];
  if (spanId !== undefined && spanId !== "") {
    view.span_id = spanId;
  }
  if (capability !== undefined) {
    view.capability = capability;
  }
  const event = attributes[LOG_ATTRIBUTE_KEYS.event];
  if (event !== undefined && event !== "") {
    view.event = event;
  }
  return view;
}

/**
 * 能力白名单裁剪（O-12）。
 *
 *   - 没有能力属性 → **省略**该字段（不是 `unknown`——"没声明"与"声明了但
 *     平台不认识"是两件事，混在一起会掩盖白名单裁剪是否生效）；
 *   - 属性值在已声明清单里 → 原样透出；
 *   - 属性值**不在**清单里 → 降级成 `unknown`。
 */
function resolveCapability(
  value: string | undefined,
  declaredCapabilities: readonly string[],
): string | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }
  return declaredCapabilities.includes(value) ? value : UNKNOWN_CAPABILITY;
}

/**
 * 实时事件的仓储端口。
 *
 * **契约依据**：
 *   - `docs/adr/0010-event-bus-and-outbox.md` 决策 1（业务写与发件箱写**同一事务**）；
 *   - `docs/platform/audit-events.md` 规则 **A-03**（审计与业务写同事务）、
 *     **A-25**（事务发件箱）、**A-27**（`dedupe_key` 的四段格式）、
 *     **A-28**（唯一索引冲突 = 幂等成功）；
 *   - `docs/data/database-ddl.sql` 的 `event_outbox` 与 `audit_events`。
 *
 * 本文件属于 `application` 层：**不含** SQL、不含 NestJS 装饰器、
 * 不含数据库驱动（工程规范 ES-10 / ES-11 / ES-12）。
 *
 * ## 事件流读的是 `event_outbox`，不是另一张"事件表"
 *
 * 平台**没有**独立的 `agent_events` 表——所有平台业务事件（`config.updated` 等）
 * 与智能体上报的事件都落在同一张 `event_outbox` 里。理由是 ADR-0010 决策 1：
 * 事件与业务写在**同一个事务**里落库，所以事件表就是业务写的**发件箱**。
 * 再开一张事件表就得再写一次"业务写 → 事件写"的同步，那条同步链路迟早会漏。
 *
 * ## 幂等靠 `dedupe_key` 的唯一索引，不靠"先查再写"
 *
 * "先查有没有、再决定写不写"在并发下是不成立的：两个相同的上报请求可以同时
 * 通过"没有"这一检查，然后都去写——除非写入本身带唯一约束。
 * 所以 `appendAgentEvent` 的写入是 `ON CONFLICT (dedupe_key) DO NOTHING`，
 * **冲突即幂等成功**（A-28），且此时**不写第二条审计行**。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { AuditEvent } from "../audit/audit-sink";
import type { RealtimeEventType, StoredRealtimeEvent } from "../../domain/events/realtime-event";

/** 要写入发件箱的一条事件。 */
export interface AgentEventWrite {
  /** 事件类型（19 种闭集之一）。 */
  readonly event_type: RealtimeEventType;
  /** 聚合根类型（如 `agent` / `deployment`）。 */
  readonly aggregate_type: string;
  /** 聚合根 id。 */
  readonly aggregate_id: string;
  /** 事件载荷。 */
  readonly payload: Record<string, unknown>;
  /** 事件发生时刻（ISO 8601）。 */
  readonly occurred_at: string;
  /**
   * 幂等键（A-27 的四段格式）。
   *
   * 由应用层构造——它只依赖**客户端提交的**内容，所以在写库之前就能算出来，
   * 不需要"写完才知道"的版本号（那是配置写入的情形）。
   */
  readonly dedupe_key: string;
}

/** 写入结果。 */
export interface AgentEventWriteResult {
  /** 事件 id（新建的或幂等命中的**既有**那一条）。 */
  readonly event_id: string;
  /** 入库时刻（ISO 8601）。 */
  readonly created_at: string;
  /**
   * 事件发生时刻（ISO 8601）。
   *
   * 幂等命中时是**既有**那一条的发生时刻——不是本次提交的时刻。
   * 客户端据此判断"我上报的是不是同一件事"。
   */
  readonly occurred_at: string;
  /**
   * 是否**幂等命中**。
   *
   * `true` = 本次没有新建事件（同一 `dedupe_key` 此前已入队），也**没有**写审计行。
   */
  readonly duplicate: boolean;
}

/**
 * 事件流游标。
 *
 * 游标是**位置**而不是偏移量：`(created_at, id)` 组成一个全序，
 * 翻页用 `(created_at, id) > (:created_at, :id)` 表达。
 */
export interface EventCursor {
  readonly event_id: string;
  readonly created_at: string;
}

/** 事件流的查询条件。 */
export interface ProjectEventQuery {
  /** 项目 id。 */
  readonly project_id: string;
  /** 游标：从**这条之后**开始取。缺省 = 从 `since` 之后开始。 */
  readonly after?: EventCursor;
  /**
   * 起始水位线（ISO 8601）。
   *
   * **只有**新连接（没有 `Last-Event-ID`）才需要它：新连接从"现在"开始投递，
   * 而不是把保留期（默认 30 天）里的历史事件一次性灌给客户端。
   */
  readonly since?: string;
  /** 事件类型过滤；缺省 = 全部类型。 */
  readonly event_types?: readonly RealtimeEventType[];
  /** 单批最多取多少条。 */
  readonly limit: number;
}

/** 实时事件仓储端口。 */
export interface EventRepository {
  /**
   * 写入一条事件，并**在同一事务**里写审计行。
   *
   * 幂等命中（同一 `dedupe_key` 已在发件箱里）时**不写审计行**——
   * A-28：同一动作 + 同一判别串不得产生第二条审计行。
   *
   * @param audit 审计事件。仓储会补上 `detail.event_id`（写入后才知道）。
   */
  appendAgentEvent(
    ctx: RequestContext,
    write: AgentEventWrite,
    audit: AuditEvent,
  ): Promise<AgentEventWriteResult>;

  /**
   * 按 `(created_at, id)` 升序取回项目范围内的事件。
   *
   * **项目范围**的判定（ES-56：JOIN 两侧都带 `tenant_id`）：
   *   - `project_id = :pid` 的事件（平台业务事件）；
   *   - `project_id IS NULL` 且聚合根是**部署在本项目**的智能体的事件
   *     （智能体上报的事件走 B 类路径，没有项目上下文）。
   */
  listProjectEvents(
    ctx: RequestContext,
    query: ProjectEventQuery,
  ): Promise<readonly StoredRealtimeEvent[]>;

  /**
   * 查一个游标位置。
   *
   * 游标必须在**项目范围内**才有效——别的项目的 `event_id` 拿过来续传，
   * 等于让调用方把别的项目的事件拉进自己的流里。
   *
   * @returns 找不到（不存在、已过保留期、或不在项目范围内）→ `null`
   */
  findEventCursor(
    ctx: RequestContext,
    projectId: string,
    eventId: string,
  ): Promise<EventCursor | null>;

  /**
   * 取**数据库**的当前时刻。
   *
   * 新连接的水位线必须用**数据库时钟**而不是应用时钟：事件行的 `created_at`
   * 也是数据库写的，两边时钟不一致会让水位线落在"未来"或"过去"，
   * 前者丢事件、后者把历史一次性灌进来。
   */
  currentTimestamp(ctx: RequestContext): Promise<string>;
}

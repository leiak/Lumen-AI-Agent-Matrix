/**
 * 智能体上报事件的用例（`POST /v1/agents/{agent_id}/events`）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `reportAgentEvent`（**202 已受理**）与
 *     `AgentEvent` schema；
 *   - `docs/contracts/api-index.md` §2.1 的 **B 类路径**（智能体自持路径，
 *     `ctx.project_id` 恒为空串，AI-24）与 AI-04 / AS-07（以 key 反查的
 *     `agent_id` 为准）；
 *   - `docs/adr/0010-event-bus-and-outbox.md` 决策 1（事务发件箱）、
 *     决策 7（至少一次投递 + 消费端幂等）；
 *   - `docs/platform/audit-events.md` 规则 **A-01**（业务写 100% 审计）、
 *     **A-03**（审计与业务写同事务）、**A-16**（详情里不落原始请求体）、
 *     **A-27** / **A-28**（幂等键与幂等成功）。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器（ES-10 / ES-11 / ES-12）。
 *
 * ## 为什么返回 **202** 而不是 200
 *
 * 上报端点做的是"**收下**"，不是"**做完**"：事件进发件箱就算成功，
 * 投递到消息总线是**异步**的（ADR-0010 决策 5：消息总线不可用**不阻断**主链路）。
 * 返回 200 会让调用方以为"事件已经送达消费者"，而实际上它可能还在发件箱里排队。
 * 202 的语义正是"已受理，处理尚未完成"。
 *
 * ## 幂等：同一份上报重复提交 = 同一个事件
 *
 * 智能体在网络抖动时会重试。若每次重试都产生一条新事件，事件流里就会出现
 * "同一次业务动作被记了 N 遍"，下游按事件做的计数与状态就会漂。
 * 所以幂等键由**客户端提交的内容**算出（见 `event-dedupe.ts`），
 * 命中唯一索引即视为"该事件已入队"，返回**同一个** `event_id`，
 * 且**不写第二条审计行**（A-28）。
 *
 * ## 审计详情里**不落**事件载荷
 *
 * A-16：审计详情不得放原始请求体——事件载荷是智能体自述的业务内容，
 * 里面可能有用户数据。审计只记"谁、什么类型、哪一条事件"，
 * 需要看内容时去 `event_outbox.payload`（受保留期约束）。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  REALTIME_EVENT_TYPES,
  isRealtimeEventType,
  type RealtimeEventType,
} from "../../domain/events/realtime-event";
import { buildReportedEventDedupeKey } from "./event-dedupe";
import type { AgentEventWrite, EventRepository } from "./event.repository";

/** 上报事件的命令。 */
export interface ReportAgentEventCommand {
  /** 上报者（智能体）id——以 key 反查出的那个（AI-04 / AS-07）。 */
  readonly agent_id: string;
  /** 事件类型（19 种闭集之一）。 */
  readonly event_type: RealtimeEventType;
  /** 事件载荷（智能体自述的业务内容）。 */
  readonly payload: Record<string, unknown>;
  /** 事件发生时刻（客户端可自带；不带给就用服务端时刻）。 */
  readonly occurred_at?: string;
}

/** 上报结果。 */
export interface ReportAgentEventResult {
  /** 事件 id（新建的或幂等命中的**既有**那一条）。 */
  readonly event_id: string;
  readonly event_type: RealtimeEventType;
  /**
   * 是否**新建**。
   *
   * `false` = 幂等命中：同一次上报此前已入队，本次没有新建事件、也没有写审计行。
   */
  readonly accepted: boolean;
  /** 事件发生时刻。 */
  readonly occurred_at: string;
}

/** 上报用例的可调参数。 */
export interface ReportAgentEventOptions {
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
}

export class ReportAgentEventUseCase {
  constructor(
    private readonly repository: EventRepository,
    private readonly options: ReportAgentEventOptions = {},
  ) {}

  /**
   * 受理一次事件上报。
   *
   * @throws PlatformError `10001`（事件类型不在闭集里 —— 接口层已拦一道，
   *   这里是纵深防御）。
   */
  async execute(
    command: ReportAgentEventCommand,
    ctx: RequestContext,
  ): Promise<ReportAgentEventResult> {
    const now = this.options.now?.() ?? new Date();

    // 纵深防御：接口层已经拦过一道闭集（A-35），这里再拦一道——
    // 事件类型一旦漏进发件箱，控制台的分派逻辑就会"不认识"它，
    // 而"不认识"的表现是**静默丢弃**，不是报错。
    if (!isRealtimeEventType(command.event_type)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "事件类型不在闭集里", {
        field: "event_type",
        reason: `取值必须是 ${REALTIME_EVENT_TYPES.join(" / ")} 之一`,
      });
    }

    // 幂等键只覆盖**客户端提交**的字段：服务端补的时间戳一旦参与计算，
    // 每次重试都会算出不同的指纹，幂等就失效了。
    const dedupeKey = buildReportedEventDedupeKey({
      event_type: command.event_type,
      aggregate_type: "agent",
      aggregate_id: command.agent_id,
      ...(command.occurred_at === undefined ? {} : { occurred_at: command.occurred_at }),
      payload: command.payload,
    });

    const occurredAt = command.occurred_at ?? now.toISOString();

    const write: AgentEventWrite = {
      event_type: command.event_type,
      aggregate_type: "agent",
      aggregate_id: command.agent_id,
      payload: {
        source: "agent",
        agent_id: command.agent_id,
        occurred_at: occurredAt,
        trace_id: ctx.trace_id,
        data: command.payload,
      },
      occurred_at: occurredAt,
      dedupe_key: dedupeKey,
    };

    const result = await this.repository.appendAgentEvent(ctx, write, {
      action: "agent.event_report",
      resource_type: "agent",
      resource_id: command.agent_id,
      // **不落事件载荷**（A-16）：只记"谁报的、什么类型、哪一条事件"。
      detail: {
        agent_id: command.agent_id,
        event_type: command.event_type,
      },
    });

    return {
      event_id: result.event_id,
      event_type: command.event_type,
      accepted: !result.duplicate,
      occurred_at: result.occurred_at,
    };
  }
}

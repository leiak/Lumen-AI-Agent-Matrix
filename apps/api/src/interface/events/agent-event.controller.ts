/**
 * 智能体事件上报端点。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `reportAgentEvent`（**202 已受理**）与
 *     `AgentEvent` schema；
 *   - `docs/contracts/api-index.md` §2.1 的 **B 类路径**（智能体自持路径）、
 *     AI-24（`ctx.project_id` 恒为空串）、AI-04 / AS-07（以 key 反查的
 *     `agent_id` 为准，路径里的只作一致性校验）；
 *   - `docs/adr/0010-event-bus-and-outbox.md` 决策 1（事务发件箱）与决策 7
 *     （至少一次投递 + 消费端幂等）；
 *   - `docs/platform/audit-events.md` 规则 **A-01 / A-03 / A-16 / A-27 / A-28**。
 *
 * ## 端点契约速览
 *
 * | operationId      | 路径                                | 允许主体 | 权限点 | 备注                       |
 * | ---------------- | ----------------------------------- | -------- | ------ | -------------------------- |
 * | `reportAgentEvent` | `POST /v1/agents/{agent_id}/events` | `agent` | —      | 路径**不含** `project_id`  |
 *
 * ## 为什么返回 202 而不是 200
 *
 * 端点做的是"**收下**"，不是"**做完**"：事件进发件箱就算成功，投递到消息总线
 * 是**异步**的（ADR-0010 决策 5：消息总线不可用**不阻断**主链路）。
 * 200 会让调用方以为"事件已经送达消费者"，而它可能还在发件箱里排队。
 *
 * ## 为什么事件类型是**闭集**
 *
 * 事件类型会同时出现在 `event_outbox.event_type`、`openapi` 的枚举与控制台
 * 的分派逻辑里。任何一处多出一个值，另外两处就会"不认识"它——而不认识的表现
 * 不是报错，是事件被**静默丢弃**。所以闭集之外的类型一律 `10001` 拒绝。
 */

import { Body, Controller, HttpCode, Param, Post, Req, UseGuards } from "@nestjs/common";
import { ERROR_CODES, PlatformError, successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { assertAgentScope } from "../../application/health/agent-scope";
import type { AuthenticatedPrincipal } from "../../application/auth/principal";
import type { ReportAgentEventResult } from "../../application/events/report-agent-event.usecase";
import { ReportAgentEventUseCase } from "../../application/events/report-agent-event.usecase";
import { isRealtimeEventType, type RealtimeEventType } from "../../domain/events/realtime-event";
import { AllowPrincipalTypes, AuthGuard, type AuthenticatedRequest } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";

/** 响应 `data`（openapi `Envelope` 的 `data`）。 */
export type AgentEventPayload = {
  readonly event_id: string;
  readonly event_type: RealtimeEventType;
  /** 是否**新建**；`false` = 幂等命中（同一份上报此前已入队）。 */
  readonly accepted: boolean;
  readonly occurred_at: string;
};

/** 解析后的上报请求体。 */
export interface AgentEventRequestBody {
  readonly event_type: RealtimeEventType;
  readonly payload: Record<string, unknown>;
  readonly occurred_at?: string;
}

/** 请求体允许的字段（顶层不接受未知字段）。 */
const AGENT_EVENT_KEYS: readonly string[] = ["event_type", "payload", "occurred_at"];

/** 抛 `10001 INVALID_PARAM`（带字段名与原因）。 */
function invalid(field: string, reason: string): PlatformError {
  return new PlatformError(ERROR_CODES.INVALID_PARAM, reason, { field, reason });
}

/** 拒绝未知字段（openapi `additionalProperties: false` 必须真的生效）。 */
function rejectUnknownFields(record: Record<string, unknown>): void {
  const unknownKeys = Object.keys(record).filter((key) => !AGENT_EVENT_KEYS.includes(key));
  const unknownKey = unknownKeys[0];
  if (unknownKey !== undefined) {
    throw invalid(unknownKey, `未知字段：${unknownKeys.join("、")}`);
  }
}

/**
 * 解析并校验上报请求体。
 *
 * - `event_type` **必填**且必须在 19 种闭集里；
 * - `payload` **必填**且必须是 JSON 对象——它是智能体自述的业务内容，
 *   数组 / 标量都不是"载荷"；
 * - `occurred_at` 可选，给了就必须是 ISO-8601 时间。
 */
export function parseAgentEventRequest(body: unknown): AgentEventRequestBody {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw invalid("body", "请求体必须是 JSON 对象");
  }
  const record = body as Record<string, unknown>;
  rejectUnknownFields(record);

  const rawType = record["event_type"];
  if (typeof rawType !== "string" || rawType.length === 0) {
    throw invalid("event_type", "必填字段缺失或类型不合法");
  }
  if (!isRealtimeEventType(rawType)) {
    throw invalid("event_type", "取值不在实时事件类型闭集里");
  }

  const rawPayload = record["payload"];
  if (rawPayload === null || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    throw invalid("payload", "必须是 JSON 对象");
  }

  const rawOccurredAt = record["occurred_at"];
  if (rawOccurredAt !== undefined) {
    if (typeof rawOccurredAt !== "string") {
      throw invalid("occurred_at", "类型不合法");
    }
    if (Number.isNaN(Date.parse(rawOccurredAt))) {
      throw invalid("occurred_at", "必须是 ISO-8601 时间");
    }
  }

  return {
    event_type: rawType,
    payload: rawPayload as Record<string, unknown>,
    ...(rawOccurredAt === undefined ? {} : { occurred_at: rawOccurredAt }),
  };
}

/** 取出已认证主体（Guard 已挂 `req.auth`）。 */
function requirePrincipal(request: AuthenticatedRequest): AuthenticatedPrincipal {
  const auth = request.auth;
  if (auth === undefined) {
    throw new PlatformError(ERROR_CODES.UNAUTHENTICATED, "未认证");
  }
  return auth.principal;
}

@Controller("v1/agents/:agent_id/events")
export class AgentEventController {
  constructor(private readonly reportUseCase: ReportAgentEventUseCase) {}

  /**
   * 上报一条业务事件。
   *
   * 允许主体只有 `agent`（AS-03：bootstrap key 不能用来上报事件）。
   */
  @Post()
  @HttpCode(202)
  @UseGuards(AuthGuard)
  @AllowPrincipalTypes("agent")
  async report(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<Envelope<AgentEventPayload>> {
    const payload = parseAgentEventRequest(body);
    const principal = requirePrincipal(request);
    // 以 key 反查出的 agent_id 为准；路径里的那个只作一致性校验（AS-07 / AI-04）。
    assertAgentScope(principal, agentId);

    const result: ReportAgentEventResult = await this.reportUseCase.execute(
      {
        agent_id: principal.agent_id ?? agentId,
        event_type: payload.event_type,
        payload: payload.payload,
        ...(payload.occurred_at === undefined ? {} : { occurred_at: payload.occurred_at }),
      },
      ctx,
    );

    return successEnvelope<AgentEventPayload>(
      {
        event_id: result.event_id,
        event_type: result.event_type,
        accepted: result.accepted,
        occurred_at: result.occurred_at,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }
}

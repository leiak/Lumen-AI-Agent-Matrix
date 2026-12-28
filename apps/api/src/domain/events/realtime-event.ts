/**
 * 实时事件的**类型闭集**与纯函数（领域内核）。
 *
 * **契约依据**：
 *   - `docs/platform/audit-events.md` §8.3（19 种事件类型的闭集）与规则 **A-33**
 *     （新增事件类型必须同步改 `openapi.yaml` 的枚举与该表）；
 *   - `docs/contracts/openapi.yaml` 的 `RealtimeEvent` schema 与 `streamEvents`；
 *   - `docs/adr/0010-event-bus-and-outbox.md` 决策 5（事务发件箱）与决策 7
 *     （至少一次投递 + 消费端幂等）。
 *
 * 本文件是**纯 TypeScript**：不引 NestJS、不引数据库驱动（ES-10）。
 *
 * ## 为什么"事件类型"是一个**闭集**而不是自由字符串
 *
 * 事件类型会同时出现在三个地方：`event_outbox.event_type`、`openapi` 的枚举、
 * 以及控制台按类型分派处理器的依据。任何一处多出一个值，另外两处就会"不认识"它——
 * 而**不认识**的表现不是报错，是事件被静默丢弃（控制台不刷新）或落到默认分支。
 *
 * 所以这里把 19 种类型写死成常量数组，并让**代码**（本文件）与**契约**
 * （`openapi.yaml` + `audit-events.md`）保持逐字一致（A-33）。
 *
 * ## 智能体上报的事件**也**在这 19 种里
 *
 * `reportAgentEvent` 允许智能体上报的事件类型与平台自身产生的事件类型**同集**——
 * 平台不另开一套"智能体私有事件类型"，否则 `streamEvents` 的消费方就得维护
 * 两套分派逻辑，而"这条事件该不该刷新页面"往往只取决于类型前缀（`task.` / `alert.`）。
 * 上报时按类型选一个即可，闭集之外的类型一律 `10001` 拒绝。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

/**
 * 实时事件类型闭集（19 种，与 `openapi.yaml` 的 `RealtimeEvent.event_type` 枚举
 * 以及 `audit-events.md` §8.3 的表格**逐字一致**）。
 *
 * 顺序即 `audit-events.md` §8.3 的分类顺序，便于两处逐行比对。
 */
export const REALTIME_EVENT_TYPES = [
  // 智能体生命周期
  "agent.online",
  "agent.offline",
  "agent.degraded",
  "agent.disabled",
  "agent.registered",
  "agent.updated",
  // 凭证
  "credential.rotated",
  "credential.revoked",
  // 调用
  "call.started",
  "call.finished",
  "call.failed",
  // 任务
  "task.created",
  "task.updated",
  "task.finished",
  // 告警
  "alert.triggered",
  "alert.resolved",
  // 配置
  "config.updated",
  // 编排
  "orchestration.started",
  "orchestration.finished",
] as const;

/** 实时事件类型。 */
export type RealtimeEventType = (typeof REALTIME_EVENT_TYPES)[number];

/** 判断一个字符串是否在事件类型闭集里。 */
export function isRealtimeEventType(value: string): value is RealtimeEventType {
  return (REALTIME_EVENT_TYPES as readonly string[]).includes(value);
}

/**
 * 解析 `event_types` 过滤参数（逗号分隔）。
 *
 * - 缺省 / 空串 → `undefined`（**不过滤**，订阅全部类型）；
 * - 重复的类型 → 去重（`task.created,task.created` 与 `task.created` 等价）；
 * - 不在闭集里的类型 → `10001` + `details.field = "event_types"`，
 *   并把**允许的取值**列进 `details.reason`——调用方不必翻文档就知道该传什么。
 *
 * ## 为什么不静默丢弃非法类型
 *
 * 静默丢弃会让调用方以为"我订阅了 `alert.trigged`"，实际收到的是**未过滤**的全量
 * （或过滤后的其它类型）——"结果多了一倍"比"请求被拒"难查得多。
 */
export function parseEventTypesFilter(raw: unknown): readonly RealtimeEventType[] | undefined {
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  if (typeof raw !== "string") {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "event_types 只能是单值", {
      field: "event_types",
      reason: "该参数只接受单个取值（逗号分隔的事件类型列表）",
    });
  }
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    return undefined;
  }
  const types: RealtimeEventType[] = [];
  for (const part of parts) {
    if (!isRealtimeEventType(part)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "event_types 取值非法", {
        field: "event_types",
        reason: `取值必须是 ${REALTIME_EVENT_TYPES.join(" / ")} 之一`,
      });
    }
    if (!types.includes(part)) {
      types.push(part);
    }
  }
  return types;
}

/**
 * 发件箱里的**一行**（存储形态）。
 *
 * `occurred_at` 与 `created_at` 是两个不同的时刻：
 *   - `occurred_at` = 事件**发生**的时刻（智能体上报时可自带）；
 *   - `created_at`  = 事件**入库**的时刻（数据库时钟）。
 * 事件流对外只暴露 `occurred_at`；`created_at` 只用于**翻页**（游标）。
 */
export interface StoredRealtimeEvent {
  readonly event_id: string;
  readonly event_type: RealtimeEventType;
  /** 事件发生时刻（ISO 8601）。 */
  readonly occurred_at: string;
  /** 链路 id；平台自身产生的事件一定有，智能体上报的可为空。 */
  readonly trace_id: string | undefined;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly payload: Record<string, unknown>;
  /** 入库时刻（ISO 8601）——游标翻页用。 */
  readonly created_at: string;
}

/**
 * 上给客户端的**一条事件**（线上形态）。
 *
 * 与 `StoredRealtimeEvent` 的差别只有两处：`aggregate` 被压成 `{type, id}`，
 * 以及 `trace_id` 变成**可选**（`openapi` 里它不是必填项）。
 */
export interface RealtimeEvent {
  readonly event_id: string;
  readonly event_type: RealtimeEventType;
  readonly occurred_at: string;
  readonly trace_id?: string;
  readonly aggregate: {
    readonly type: string;
    readonly id: string;
  };
  readonly payload: Record<string, unknown>;
}

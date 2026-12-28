/**
 * 平台实时事件流（SSE）的消费端。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `streamEvents` 与 `RealtimeEvent` schema，
 * 以及 `docs/platform/console-views.md` §15.2（实时事件流）。
 *
 * ## 两条通道，两种用法
 *
 * - {@link openTaskEventStream}：V-06 的实时通道只需要**任务状态变更**事件
 *   （`task.created` / `task.updated` / `task.finished`），所以连接时带上
 *   `event_types` 过滤参数（契约支持），收到事件后再按 `aggregate.id` 过滤出
 *   **当前任务**的那一条。
 * - {@link openProjectEventStream}：V-12 的项目事件流订阅**全部类型**（可按类型
 *   过滤），并支持 `Last-Event-ID` 断线续传。
 *
 * ## CV-37：不得假定字段一定存在
 *
 * 事件负载按"至少含 `event_id` / `event_type` / `occurred_at`"处理，
 * 其余一律按可选处理；解析失败（不是合法 JSON）**静默丢弃**，不打断页面。
 */
import type { ApiClient } from "./client";

/** 平台事件（openapi `RealtimeEvent`）。 */
export interface RealtimeEvent {
  readonly event_id?: string;
  readonly event_type?: RealtimeEventType;
  readonly occurred_at?: string;
  readonly trace_id?: string;
  readonly aggregate?: {
    readonly type?: string;
    readonly id?: string;
  };
  readonly payload?: Readonly<Record<string, unknown>>;
}

/**
 * 实时事件类型闭集（19 种）。
 *
 * 与 `apps/api/src/domain/events/realtime-event.ts` 的 `REALTIME_EVENT_TYPES`
 * 以及 `docs/contracts/openapi.yaml` 的 `RealtimeEvent.event_type` 枚举**逐字一致**。
 *
 * ## 为什么控制台要自己抄一份
 *
 * 契约是唯一的真源，但前端**不能**去 import 后端包的源码（依赖方向反了）。
 * 所以这里维护一份**带注释指回真源**的副本——真源改了，前端的类型联合会编译失败，
 * 这正是我们要的"契约漂移可被发现"（规则 CV-48）。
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

/** 任务相关的事件类型（`RealtimeEvent.event_type` 闭集里以 `task.` 开头的三个）。 */
export const TASK_EVENT_TYPES = "task.created,task.updated,task.finished";

/**
 * 解析一条事件负载。
 *
 * 不是合法 JSON（或不是对象）时返回 `null`——**不抛错**：
 * 一条坏消息不该让整条实时通道断掉。
 */
export function parseRealtimeEvent(data: string): RealtimeEvent | null {
  try {
    const parsed: unknown = JSON.parse(data);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    // `RealtimeEvent` 的字段**全部可选**，所以一个普通对象就能满足它——
    // 这里的"解析"只是把 `unknown` 收窄到对象，不是字段级的校验。
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 事件是否属于某个任务。
 *
 * 两个条件都要满足：事件类型是 `task.*`，且 `aggregate.id` 等于目标任务。
 * 缺 `aggregate` 的事件**无法归属**，一律不命中（CV-37）。
 */
export function isTaskEvent(event: RealtimeEvent, taskId: string): boolean {
  const eventType = event.event_type ?? "";
  if (!eventType.startsWith("task.")) {
    return false;
  }
  return event.aggregate?.id === taskId;
}

/**
 * 事件去重器（CV-36）。
 *
 * SSE 事件是 **at-least-once** 投递，同一个 `event_id` 可能到达多次；
 * 不去重会让"刷新计数"之类的逻辑漂移。
 *
 * 缺 `event_id` 的事件**不参与**去重——没有键就没有"同一个事件"的概念，
 * 强行按内容去重会误杀合法事件。
 */
export function createEventDeduper(): (eventId: string | undefined) => boolean {
  const seen = new Set<string>();
  return (eventId: string | undefined): boolean => {
    if (eventId === undefined || eventId === "") {
      return true;
    }
    if (seen.has(eventId)) {
      return false;
    }
    seen.add(eventId);
    return true;
  };
}

export interface TaskEventStreamOptions {
  readonly client: ApiClient;
  readonly projectId: string;
  readonly taskId: string;
  readonly signal: AbortSignal;
  /** 命中当前任务的事件（已去重）。 */
  readonly onTaskEvent: (event: RealtimeEvent) => void;
}

/**
 * 打开任务事件流。
 *
 * 通道不可用（端点不存在、403、网络中断）时**抛错**——
 * 调用方据此降级为轮询并标注（CV-23）。
 */
export async function openTaskEventStream(options: TaskEventStreamOptions): Promise<void> {
  const dedupe = createEventDeduper();

  await options.client.streamEvents(`/v1/projects/${options.projectId}/events/stream`, {
    query: { event_types: TASK_EVENT_TYPES },
    signal: options.signal,
    onMessage: (data) => {
      const event = parseRealtimeEvent(data);
      if (event === null) {
        return;
      }
      if (!isTaskEvent(event, options.taskId)) {
        return;
      }
      if (!dedupe(event.event_id)) {
        return;
      }
      options.onTaskEvent(event);
    },
  });
}

export interface ProjectEventStreamOptions {
  readonly client: ApiClient;
  readonly projectId: string;
  readonly signal: AbortSignal;
  /** 只订阅这些类型；缺省 = 订阅全部。 */
  readonly eventTypes?: readonly RealtimeEventType[];
  /**
   * 断线续传游标：上一条事件的 `event_id`。
   *
   * 服务端据此在**项目范围**内解析游标并从该位置**之后**续传；
   * 游标不存在 / 已过保留期 → 服务端返回 `400`（**不**静默从头开始）。
   */
  readonly lastEventId?: string;
  /** 收到一条**新**事件（已按 `event_id` 去重）。 */
  readonly onEvent: (event: RealtimeEvent) => void;
  /** 通道已建立（响应头到达且确认是 SSE 流）。 */
  readonly onOpen?: () => void;
}

/**
 * 打开项目事件流（V-12）。
 *
 * 与 {@link openTaskEventStream} 的差别：不过滤到单个任务，且**支持续传游标**。
 *
 * ## 去重放在这一层
 *
 * SSE 是 **at-least-once** 投递（规则 CV-36）：同一个 `event_id` 可能到达多次。
 * 去重器按 `event_id` 去重；**缺** `event_id` 的事件**不参与**去重——
 * 没有键就没有"同一个事件"的概念，强行按内容去重会误杀合法事件。
 */
export async function openProjectEventStream(options: ProjectEventStreamOptions): Promise<void> {
  const dedupe = createEventDeduper();

  await options.client.streamEvents(`/v1/projects/${options.projectId}/events/stream`, {
    query:
      options.eventTypes === undefined || options.eventTypes.length === 0
        ? undefined
        : { event_types: options.eventTypes.join(",") },
    signal: options.signal,
    lastEventId: options.lastEventId,
    onOpen: options.onOpen,
    onMessage: (data) => {
      const event = parseRealtimeEvent(data);
      if (event === null) {
        return;
      }
      if (!dedupe(event.event_id)) {
        return;
      }
      options.onEvent(event);
    },
  });
}

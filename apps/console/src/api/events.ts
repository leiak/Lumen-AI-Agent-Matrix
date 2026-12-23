/**
 * 平台实时事件流（SSE）的消费端。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `streamEvents` 与 `RealtimeEvent` schema，
 * 以及 `docs/platform/console-views.md` §15.2（实时事件流）。
 *
 * ## 这一页只关心"任务变了"
 *
 * V-06 的实时通道只需要**任务状态变更**事件：`task.created` / `task.updated` /
 * `task.finished`。所以连接时带上 `event_types` 过滤参数（契约支持），
 * 收到事件后再按 `aggregate.id` 过滤出**当前任务**的那一条。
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
  readonly event_type?: string;
  readonly occurred_at?: string;
  readonly trace_id?: string;
  readonly aggregate?: {
    readonly type?: string;
    readonly id?: string;
  };
  readonly payload?: Readonly<Record<string, unknown>>;
}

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

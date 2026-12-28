/**
 * SSE 解析与任务事件过滤的行为断言。
 *
 * 覆盖的契约条目：
 * - **CV-23**：任务页优先用 `GET /v1/projects/{project_id}/events/stream` 接收
 *   任务状态变更事件（`event_type` 含 `task`）。
 * - **CV-36**：SSE 事件是 at-least-once 投递，前端按 `event_id` 幂等去重。
 * - **CV-37**：前端**不得**假定 SSE 事件里字段一定存在。
 */
import { describe, expect, it } from "vitest";

import { createEventDeduper, isTaskEvent, parseRealtimeEvent } from "../../src/api/events";
import { createSseParser } from "../../src/api/sse";

const TASK_ID = "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

describe("SSE 帧解析", () => {
  it("空行分隔帧，data 字段拼回负载", () => {
    const parser = createSseParser();

    const frames = parser.push('event: message\ndata: {"a":1}\n\n');

    expect(frames).toHaveLength(1);
    expect(frames[0]?.event).toBe("message");
    expect(frames[0]?.data).toBe('{"a":1}');
  });

  it("多行 data 用换行拼接（不是丢掉后续行）", () => {
    const parser = createSseParser();

    const frames = parser.push("data: 第一行\ndata: 第二行\n\n");

    expect(frames[0]?.data).toBe("第一行\n第二行");
  });

  it("注释行（以冒号开头）被忽略", () => {
    const parser = createSseParser();

    const frames = parser.push(': keep-alive\ndata: {"a":1}\n\n');

    expect(frames).toHaveLength(1);
    expect(frames[0]?.data).toBe('{"a":1}');
  });

  it("半包输入不产生帧，等后续 chunk 补齐", () => {
    const parser = createSseParser();

    expect(parser.push('data: {"a":')).toHaveLength(0);
    const frames = parser.push("1}\n\n");

    expect(frames).toHaveLength(1);
    expect(frames[0]?.data).toBe('{"a":1}');
  });
});

describe("实时事件解析", () => {
  it("合法 JSON 解析成事件对象", () => {
    const event = parseRealtimeEvent(
      JSON.stringify({
        event_id: "evt_1",
        event_type: "task.updated",
        occurred_at: "2026-12-22T07:31:00.000Z",
        aggregate: { type: "task", id: TASK_ID },
      }),
    );

    expect(event?.event_id).toBe("evt_1");
    expect(event?.event_type).toBe("task.updated");
  });

  it("非法 JSON 返回 null 而不是抛错（CV-37：不得假定负载形状）", () => {
    expect(parseRealtimeEvent("not-json")).toBeNull();
  });

  it("缺字段的事件仍能解析，缺失字段按可选处理", () => {
    const event = parseRealtimeEvent(JSON.stringify({ event_id: "evt_2" }));

    expect(event?.event_id).toBe("evt_2");
    expect(event?.event_type).toBeUndefined();
    expect(event?.aggregate).toBeUndefined();
  });
});

describe("任务事件过滤", () => {
  const event = {
    event_id: "evt_1",
    // `as const`：事件类型是契约里的**闭集**，夹具必须落在闭集内，
    // 否则这条用例就失去了"类型漂移可被发现"的价值。
    event_type: "task.updated" as const,
    occurred_at: "2026-12-22T07:31:00.000Z",
    aggregate: { type: "task", id: TASK_ID },
  };

  it("本任务的事件命中", () => {
    expect(isTaskEvent(event, TASK_ID)).toBe(true);
  });

  it("别的任务的事件不命中", () => {
    expect(isTaskEvent({ ...event, aggregate: { type: "task", id: "tsk_other" } }, TASK_ID)).toBe(
      false,
    );
  });

  it("非任务类型的事件不命中", () => {
    expect(isTaskEvent({ ...event, event_type: "call.finished" }, TASK_ID)).toBe(false);
  });

  it("缺 aggregate 的事件不命中（无法归属到具体任务）", () => {
    expect(isTaskEvent({ ...event, aggregate: undefined }, TASK_ID)).toBe(false);
  });
});

describe("事件去重（CV-36）", () => {
  it("同一个 event_id 只放行一次", () => {
    const dedupe = createEventDeduper();

    expect(dedupe("evt_1")).toBe(true);
    expect(dedupe("evt_1")).toBe(false);
    expect(dedupe("evt_2")).toBe(true);
  });

  it("缺 event_id 的事件不参与去重（每次都放行）", () => {
    const dedupe = createEventDeduper();

    expect(dedupe(undefined)).toBe(true);
    expect(dedupe(undefined)).toBe(true);
  });
});

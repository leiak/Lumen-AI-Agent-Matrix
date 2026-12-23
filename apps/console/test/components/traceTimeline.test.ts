/**
 * 调用链路时间轴的**数据准备**（纯函数，无 DOM、无 i18n）。
 *
 * 覆盖的契约条目：
 * - **CV-21**：渲染必须降级安全——缺 `name` 标记出来；缺 `start_time` 的跨度
 *   排到最后；缺 `duration_ms` 与"耗时为 0"是**两件事**；任何输入都不许抛错。
 * - **CV-21a**：`span_id` 是平台自己的 `call_…` id，**不是** W3C 的 16 位十六进制
 *   span id——前端**不得**因为形态不对就丢弃跨度。
 * - **CV-06**：`duration_ms = 0` 是有效值，不能与"缺失"混为一谈。
 */
import { describe, expect, it } from "vitest";

import type { CallTraceSpan } from "../../src/api/calls";
import { buildTraceTimeline } from "../../src/components/calls/traceTimeline";

function span(overrides: Partial<CallTraceSpan> & { span_id: string }): CallTraceSpan {
  return {
    name: "agent.invoke",
    service: "agentvisor-invoke",
    start_time: "2026-12-12T07:30:00.000Z",
    duration_ms: 100,
    ...overrides,
  };
}

describe("调用链路时间轴的数据准备", () => {
  it("缺 name 时标记出来，不抛错", () => {
    const timeline = buildTraceTimeline([span({ span_id: "call_a", name: undefined })]);

    expect(timeline.rows).toHaveLength(1);
    expect(timeline.rows[0]?.nameMissing).toBe(true);
    expect(timeline.rows[0]?.name).toBeUndefined();
  });

  it("缺 start_time 的跨度排在最后，有时间的按开始时间升序", () => {
    const timeline = buildTraceTimeline([
      span({ span_id: "call_no_time", start_time: undefined, duration_ms: 5 }),
      span({ span_id: "call_late", start_time: "2026-12-12T07:30:02.000Z" }),
      span({ span_id: "call_early", start_time: "2026-12-12T07:30:00.000Z" }),
    ]);

    expect(timeline.rows.map((row) => row.spanId)).toEqual([
      "call_early",
      "call_late",
      "call_no_time",
    ]);
    expect(timeline.rows[2]?.startTimeMissing).toBe(true);
  });

  it("缺 duration_ms 与耗时为 0 是两件事（CV-06 / CV-21）", () => {
    const timeline = buildTraceTimeline([
      span({ span_id: "call_no_duration", duration_ms: undefined }),
      span({ span_id: "call_zero", duration_ms: 0 }),
    ]);

    const noDuration = timeline.rows.find((row) => row.spanId === "call_no_duration");
    const zero = timeline.rows.find((row) => row.spanId === "call_zero");

    expect(noDuration?.durationMissing).toBe(true);
    expect(noDuration?.durationMs).toBeUndefined();
    expect(zero?.durationMissing).toBe(false);
    expect(zero?.durationMs).toBe(0);
  });

  it("span_id 不是 16 位十六进制也照常保留（CV-21a）", () => {
    const timeline = buildTraceTimeline([
      span({ span_id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8" }),
      span({ span_id: "0123456789abcdef" }),
    ]);

    expect(timeline.rows.map((row) => row.spanId)).toEqual([
      "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      "0123456789abcdef",
    ]);
  });

  it("父子关系给出层级深度，父跨度缺失时回落到一级", () => {
    const timeline = buildTraceTimeline([
      span({ span_id: "call_root" }),
      span({ span_id: "call_child", parent_span_id: "call_root" }),
      span({ span_id: "call_grand", parent_span_id: "call_child" }),
      span({ span_id: "call_orphan", parent_span_id: "call_missing" }),
    ]);

    const depth = (id: string): number | undefined =>
      timeline.rows.find((row) => row.spanId === id)?.depth;

    expect(depth("call_root")).toBe(0);
    expect(depth("call_child")).toBe(1);
    expect(depth("call_grand")).toBe(2);
    expect(depth("call_orphan")).toBe(1);
  });

  it("父子成环时不抛错，深度回落到 0", () => {
    const timeline = buildTraceTimeline([
      span({ span_id: "call_a", parent_span_id: "call_b" }),
      span({ span_id: "call_b", parent_span_id: "call_a" }),
    ]);

    expect(timeline.rows).toHaveLength(2);
    expect(timeline.rows.every((row) => row.depth === 0)).toBe(true);
  });

  it("时间轴原点取最早的开始时间，条形偏移与长度由此得出", () => {
    const timeline = buildTraceTimeline([
      span({ span_id: "call_a", start_time: "2026-12-12T07:30:00.000Z", duration_ms: 200 }),
      span({ span_id: "call_b", start_time: "2026-12-12T07:30:00.050Z", duration_ms: 100 }),
    ]);

    expect(timeline.originMs).toBe(Date.parse("2026-12-12T07:30:00.000Z"));
    expect(timeline.rows[0]?.offsetMs).toBe(0);
    expect(timeline.rows[0]?.lengthMs).toBe(200);
    expect(timeline.rows[1]?.offsetMs).toBe(50);
    expect(timeline.rows[1]?.lengthMs).toBe(100);
    // 总时长 = 从最早开始到**最晚结束**（不是各段之和）——200 ms 那段盖住了 150 ms 那段。
    expect(timeline.totalMs).toBe(200);
  });

  it("空输入返回空时间轴，不抛错", () => {
    const timeline = buildTraceTimeline([]);

    expect(timeline.rows).toHaveLength(0);
    expect(timeline.originMs).toBeUndefined();
    expect(timeline.totalMs).toBeUndefined();
  });
});

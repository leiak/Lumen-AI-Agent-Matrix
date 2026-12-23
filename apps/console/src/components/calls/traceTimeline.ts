/**
 * 调用链路时间轴的**数据准备**（纯函数，无 DOM、无 i18n、无图表库）。
 *
 * 真源：`docs/platform/console-views.md` §7.2（CV-21 / CV-21a）。
 *
 * ## 为什么单独抽一层
 *
 * §7.2 的降级规则（CV-21）是**数据形状**的规则，不是画法规则：
 * "缺 `name` 显示 `span`""缺 `start_time` 排最后""缺 `duration_ms` 显示 `—`"
 * 这些判断如果散落在组件里，甘特图与表格会各判一次、两处结论不一致。
 * 所以这里先把跨度**整理成一行行可画可读的结构**，组件只负责呈现。
 *
 * ## 三条降级规则在这里的落点
 *
 * | 情况                | 这里的处理                                   | 组件里的呈现          |
 * | ------------------- | -------------------------------------------- | --------------------- |
 * | 缺 `name`           | `nameMissing = true`，`name` 留空            | 回落到 `span`         |
 * | 缺 `start_time`     | 排到**最后**，并标 `startTimeMissing = true` | 标"时间缺失"          |
 * | 缺 `duration_ms`    | `durationMissing = true`，`lengthMs` 留空     | 显示 `—`（不是 `0 ms`）|
 *
 * ## CV-21a：为什么这里**不做**任何 span_id 形态校验
 *
 * 本端点的 `span_id` 是平台自己的调用记录 id（`call_…` 形态），
 * **不是** W3C 的 16 位十六进制 span id——平台进程当前没有接入 OTel tracer
 * provider。CV-21a 明确要求前端**不得**因为形态不对就报错或丢弃跨度，
 * 所以这里**一行都不删**。
 *
 * ## 永不抛错
 *
 * CV-21 要求"渲染永不抛错"。这里的入口因此对任何输入都给出结果：
 * 时间串解析失败当作"缺开始时间"，父子成环当作根跨度，属性缺失当作空对象。
 */
import type { CallTraceSpan } from "../../api/calls";

export interface TraceSpanRow {
  /** 平台自己的调用记录 id（CV-21a：不是 W3C span id）。 */
  readonly spanId: string;
  readonly parentSpanId: string | undefined;
  /** 跨度名；缺失时为 `undefined`，由呈现层回落到 `span`。 */
  readonly name: string | undefined;
  /** 跨度名是否缺失（CV-21）。 */
  readonly nameMissing: boolean;
  readonly service: string | undefined;
  readonly agentId: string | undefined;
  readonly capability: string | undefined;
  /** 开始时间原值（ISO 串）；缺失时为 `undefined`。 */
  readonly startTime: string | undefined;
  /** 开始时间是否缺失（CV-21：这类跨度排最后并标"时间缺失"）。 */
  readonly startTimeMissing: boolean;
  readonly durationMs: number | undefined;
  /** 耗时是否缺失（CV-21：显示 `—` 而不是 `0 ms`）。 */
  readonly durationMissing: boolean;
  readonly status: string | undefined;
  readonly attributes: Readonly<Record<string, unknown>>;
  /** 层级深度：根跨度为 0，子跨度每层 +1。 */
  readonly depth: number;
  /** 相对时间轴原点的偏移（毫秒）；没有开始时间时为 `undefined`。 */
  readonly offsetMs: number | undefined;
  /** 条形长度（毫秒）；没有耗时或没有开始时间时为 `undefined`。 */
  readonly lengthMs: number | undefined;
}

export interface TraceTimeline {
  /** 整理好的行，顺序即呈现顺序。 */
  readonly rows: readonly TraceSpanRow[];
  /** 时间轴原点（最早的开始时间，毫秒时间戳）；一条都没有时为 `undefined`。 */
  readonly originMs: number | undefined;
  /** 时间轴总时长：从最早开始到最晚结束（毫秒）。 */
  readonly totalMs: number | undefined;
}

/** 解析时间串；解析不了当作"缺失"（CV-21：渲染永不抛错）。 */
function parseTime(value: string | undefined): number | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * 层级深度。
 *
 * - 没有 `parent_span_id` → 0（根）。
 * - `parent_span_id` 指向**不存在的**跨度 → 1（挂在未知根之下）。
 * - 父子成环 → 0（结构不可解，按根处理，不抛错）。
 */
function computeDepths(spans: readonly CallTraceSpan[]): number[] {
  const indexById = new Map<string, number>();
  spans.forEach((span, index) => {
    if (!indexById.has(span.span_id)) {
      indexById.set(span.span_id, index);
    }
  });

  const hasCycle = (start: number): boolean => {
    const seen = new Set<number>();
    let current = start;
    for (;;) {
      if (seen.has(current)) {
        return true;
      }
      seen.add(current);
      const currentSpan = spans[current];
      if (currentSpan === undefined) {
        return false;
      }
      const parentId = currentSpan.parent_span_id;
      if (parentId === undefined || parentId === "") {
        return false;
      }
      const parentIndex = indexById.get(parentId);
      if (parentIndex === undefined) {
        return false;
      }
      current = parentIndex;
    }
  };

  const depths = new Array<number>(spans.length).fill(0);
  const memo = new Map<number, number>();

  const depthOf = (index: number): number => {
    const cached = memo.get(index);
    if (cached !== undefined) {
      return cached;
    }
    let depth: number;
    if (hasCycle(index)) {
      depth = 0;
    } else {
      const parentId = spans[index]?.parent_span_id;
      if (parentId === undefined || parentId === "") {
        depth = 0;
      } else {
        const parentIndex = indexById.get(parentId);
        depth = parentIndex === undefined ? 1 : depthOf(parentIndex) + 1;
      }
    }
    memo.set(index, depth);
    return depth;
  };

  spans.forEach((_span, index) => {
    depths[index] = depthOf(index);
  });

  return depths;
}

/**
 * 把后端的 `spans[]` 整理成可渲染的行。
 *
 * 顺序：**有开始时间的按开始时间升序在前**，缺开始时间的排在最后（CV-21）。
 * 同一时刻的跨度保持后端给出的相对次序（`Array.prototype.sort` 自 2019 起稳定）。
 */
export function buildTraceTimeline(spans: readonly CallTraceSpan[]): TraceTimeline {
  // 显式标注类型：`Array.isArray` 的收窄会把 `spans` 变成 `any[]`，
  // 那会让下游每个字段访问都退化成 `any`（ESLint 的 unsafe-* 规则会拦）。
  const safeSpans: readonly CallTraceSpan[] = Array.isArray(spans) ? spans : [];
  const depths = computeDepths(safeSpans);
  const startTimes = safeSpans.map((span) => parseTime(span.start_time));

  const originMs = startTimes.reduce<number | undefined>((min, value) => {
    if (value === undefined) {
      return min;
    }
    return min === undefined || value < min ? value : min;
  }, undefined);

  const rows: TraceSpanRow[] = safeSpans.map((span, index) => {
    const startMs = startTimes[index];
    const durationMs = span.duration_ms;
    const durationMissing = durationMs === undefined || Number.isNaN(durationMs);
    const hasTiming = startMs !== undefined && !durationMissing;

    return {
      spanId: span.span_id,
      parentSpanId: span.parent_span_id,
      name: span.name === undefined || span.name === "" ? undefined : span.name,
      nameMissing: span.name === undefined || span.name === "",
      service: span.service,
      agentId: span.agent_id,
      capability: span.capability,
      startTime: span.start_time,
      startTimeMissing: startMs === undefined,
      durationMs: durationMissing ? undefined : durationMs,
      durationMissing,
      status: span.status,
      attributes: span.attributes ?? {},
      depth: depths[index] ?? 0,
      offsetMs: startMs === undefined || originMs === undefined ? undefined : startMs - originMs,
      lengthMs: hasTiming && originMs !== undefined ? durationMs : undefined,
    };
  });

  const ordered = [...rows].sort((left, right) => {
    const leftMissing = left.startTimeMissing;
    const rightMissing = right.startTimeMissing;
    if (leftMissing !== rightMissing) {
      // 缺开始时间的排最后（CV-21）。
      return leftMissing ? 1 : -1;
    }
    if (leftMissing) {
      return 0;
    }
    return (left.offsetMs ?? 0) - (right.offsetMs ?? 0);
  });

  const totalMs = ordered.reduce<number | undefined>((max, row) => {
    if (row.offsetMs === undefined) {
      return max;
    }
    const end = row.offsetMs + (row.lengthMs ?? 0);
    return max === undefined || end > max ? end : max;
  }, undefined);

  return { rows: ordered, originMs, totalMs };
}

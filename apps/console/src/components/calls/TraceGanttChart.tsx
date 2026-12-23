/**
 * 调用链路的**甘特图**（ECharts 自定义系列）。
 *
 * 真源：`docs/platform/console-views.md` §7.2（跨度列表 → 火焰图 / 甘特图）。
 *
 * ## 为什么是甘特图而不是火焰图
 *
 * 火焰图要求跨度**嵌套**（子跨度在父跨度内部），而本端点的 `spans[]` 只给出
 * `parent_span_id`，**不保证**子跨度的时间区间落在父跨度之内（平台自己的调用
 * 记录就是这样：一次调用里并发打了几个下游）。把不嵌套的数据画成火焰图会
 * **画错结构**。甘特图只表达"每段在什么时候开始、持续多久"，与数据一致。
 *
 * ## 规则
 *
 * - **VS-15 / VS-26**：图表只承载分布与位置，**精确读数落到表格**——
 *   所以图旁边永远有一张等价表格；摘要由**数据生成**（跨度数 / 总时长）。
 * - **VS-C6 / VS-30**：颜色**只**从 CSS 令牌读，组件里不写字面色值；
 *   暗色模式因此自动跟随令牌切换。
 * - **CV-21**：缺开始时间或缺耗时的跨度**不画条**（画不出真实的条），
 *   但它们**仍然出现在表格里**，并按降级规则标注。
 * - **CV-21a**：跨度**一个都不丢**——`span_id` 是平台自己的 `call_…` id，
 *   不是 W3C 的 16 位十六进制，前端不做形态校验。
 */
import { useEffect, useMemo, useRef } from "react";
import * as echarts from "echarts/core";
import { CustomChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type {
  CustomSeriesRenderItem,
  CustomSeriesRenderItemAPI,
  TooltipComponentFormatterCallbackParams,
} from "echarts";

import { formatDurationMs } from "../../format/format";
import { useI18n } from "../../i18n/I18nContext";
import type { TraceTimeline } from "./traceTimeline";

echarts.use([CustomChart, GridComponent, TooltipComponent, SVGRenderer]);

export interface TraceGanttChartProps {
  readonly timeline: TraceTimeline;
}

/** 条形数据项：`[行序号, 起点, 终点]`（单位毫秒）。 */
interface GanttItem {
  readonly value: [number, number, number];
  readonly name: string;
  /** tooltip 文案（由数据生成）。 */
  readonly tooltip: string;
}

/**
 * 跨度状态 → 颜色令牌。
 *
 * 只取令牌名，**不取颜色值**（VS-C6）：实际颜色在渲染时从计算样式里读，
 * 暗色模式因此自动跟随。
 */
function statusToken(status: string | undefined): string {
  if (status === undefined || status === "") {
    return "--vs-chart-1";
  }
  const lower = status.toLowerCase();
  if (lower.includes("error") || lower.includes("fail")) {
    return "--vs-state-danger";
  }
  if (lower.includes("ok") || lower.includes("success")) {
    return "--vs-state-success";
  }
  return "--vs-chart-1";
}

/** 从计算样式里读令牌——组件里不出现任何字面色值（VS-C6）。 */
function readToken(name: string, fallback: string): string {
  const styles = getComputedStyle(document.documentElement);
  const value = styles.getPropertyValue(name).trim();
  return value === "" ? fallback : value;
}

/**
 * 从 tooltip 的数据项里读出文案。
 *
 * 数据项是自由形状（ECharts 的 `OptionDataItem` 是个联合类型），
 * 所以这里按 `unknown` 处理：读不到就返回空串，**永不抛错**（CV-21）。
 */
function readTooltip(data: unknown): string {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return "";
  }
  const tooltip = (data as { readonly tooltip?: unknown }).tooltip;
  return typeof tooltip === "string" ? tooltip : "";
}

export function TraceGanttChart({ timeline }: TraceGanttChartProps): JSX.Element {
  const { t } = useI18n();
  const chartRef = useRef<HTMLDivElement | null>(null);

  const items = useMemo<GanttItem[]>(() => {
    const result: GanttItem[] = [];
    timeline.rows.forEach((row, index) => {
      // CV-21：缺开始时间或缺耗时的跨度画不出真实的条，**不画**，
      // 但它仍在表格里被标注（表格是等价读数的落点）。
      if (row.offsetMs === undefined || row.lengthMs === undefined) {
        return;
      }
      const label = row.name ?? t("call.trace.span.fallback");
      result.push({
        value: [index, row.offsetMs, row.offsetMs + row.lengthMs],
        name: label,
        tooltip: `${label} · ${formatDurationMs(row.durationMs)}`,
      });
    });
    return result;
  }, [timeline, t]);

  const summary = useMemo(
    () =>
      t("call.trace.chart.summary", {
        count: timeline.rows.length,
        duration:
          timeline.totalMs === undefined
            ? t("call.trace.chart.no.duration")
            : formatDurationMs(timeline.totalMs),
      }),
    [t, timeline.rows.length, timeline.totalMs],
  );

  useEffect(() => {
    const element = chartRef.current;
    if (element === null || items.length === 0) {
      return;
    }
    let chart: echarts.ECharts | undefined;
    try {
      const palette = {
        axis: readToken("--vs-border", "#d0d7de"),
        text: readToken("--vs-fg-secondary", "#57606a"),
      };

      /**
       * 自定义系列的绘制函数。
       *
       * `encode: { x: [1, 2], y: 0 }` 告诉 ECharts：维度 0 是**行**，
       * 维度 1、2 是 x 轴的**起止值**，于是 `api.coord` 能把时间值换算成像素。
       */
      const renderItem: CustomSeriesRenderItem = (_params, api: CustomSeriesRenderItemAPI) => {
        const categoryIndex = Number(api.value(0));
        const startPoint = api.coord([Number(api.value(1)), categoryIndex]);
        const endPoint = api.coord([Number(api.value(2)), categoryIndex]);
        const size = api.size?.([1, 0]);
        const bandHeight = Array.isArray(size) ? (size[1] ?? 0) : 0;
        const height = Math.max(bandHeight * 0.6, 6);
        // `noUncheckedIndexedAccess` 下坐标分量可能是 `undefined`——
        // 这里给兜底值，保证**永不抛错**（CV-21）。
        const x1 = startPoint[0] ?? 0;
        const y1 = startPoint[1] ?? 0;
        const x2 = endPoint[0] ?? x1;
        const width = Math.max(x2 - x1, 2);
        const row = timeline.rows[categoryIndex];
        return {
          type: "rect",
          shape: { x: x1, y: y1 - height / 2, width, height },
          style: { fill: readToken(statusToken(row?.status), "var(--vs-chart-1)") },
        };
      };

      const formatter = (params: TooltipComponentFormatterCallbackParams): string => {
        const first = Array.isArray(params) ? params[0] : params;
        return readTooltip(first?.data);
      };

      chart = echarts.init(element, undefined, { renderer: "svg" });
      chart.setOption({
        grid: { left: 8, right: 16, top: 8, bottom: 24, containLabel: true },
        xAxis: {
          type: "value",
          min: 0,
          max: timeline.totalMs === undefined ? undefined : timeline.totalMs,
          axisLabel: {
            formatter: (value: number): string => formatDurationMs(value),
            color: palette.text,
          },
          splitLine: { lineStyle: { color: palette.axis, type: "dashed" } },
        },
        yAxis: {
          type: "category",
          // 第 0 行在上，与表格的行序一致。
          inverse: true,
          data: timeline.rows.map((row) => row.name ?? t("call.trace.span.fallback")),
          axisLabel: { color: palette.text },
        },
        tooltip: { trigger: "item", formatter },
        series: [
          {
            type: "custom",
            renderItem,
            encode: { x: [1, 2], y: 0 },
            data: items,
          },
        ],
      });
    } catch {
      // 图表渲染失败**不阻塞**内容：等价表格仍然完整（VS-26）。
    }
    return () => {
      chart?.dispose();
    };
  }, [items, t, timeline.rows, timeline.totalMs]);

  if (items.length === 0) {
    return <p className="vs-distribution__empty">{t("call.trace.chart.empty")}</p>;
  }

  return (
    <figure className="vs-trace-chart" role="group" aria-labelledby="trace-chart-title">
      <figcaption id="trace-chart-title" className="vs-distribution__title">
        {t("call.trace.chart.title")}
      </figcaption>
      <p id="trace-chart-desc" className="visually-hidden">
        {summary}
      </p>
      <div
        className="vs-trace-chart__canvas"
        ref={chartRef}
        role="img"
        aria-label={summary}
        aria-describedby="trace-chart-desc"
      />
    </figure>
  );
}

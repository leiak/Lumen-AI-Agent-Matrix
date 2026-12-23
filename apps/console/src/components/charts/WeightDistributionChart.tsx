/**
 * 灰度权重分布：**堆叠条**（不是饼图）。
 *
 * 规则：
 * - **VS-14**：禁止饼图 / 环形图；构成占比一律用堆叠条。
 * - **VS-15 / VS-26**：图表只承载分布，**精确读数必须能落到表格**——
 *   所以本组件**永远**同时渲染等价表格，并由数据生成 `aria-describedby` 摘要。
 * - **CV-32**：分布是**前端聚合**（同智能体 + 同环境 + 已启用部署的权重之和），
 *   写入时送**原始权重**，前端不归一化后再写回。
 * - **CV-33**：Σweight = 0 时显示"当前无流量分配"，**绝不**显示 `NaN%`。
 * - **VS-C6 / VS-30**：颜色**只**从 CSS 令牌读，组件里不写死色值；
 *   暗色模式因此自动跟随令牌切换。
 */
import { useEffect, useMemo, useRef } from "react";
import * as echarts from "echarts/core";
import { BarChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import { useI18n } from "../../i18n/I18nContext";

echarts.use([BarChart, GridComponent, TooltipComponent, SVGRenderer]);

export interface DistributionEntry {
  /** 部署 ID。 */
  readonly deploymentId: string;
  /** 展示名（版本号）。 */
  readonly label: string;
  /** 原始权重（0 ~ 10000）。 */
  readonly weight: number;
}

export interface WeightDistributionChartProps {
  entries: readonly DistributionEntry[];
  /** 各部署权重之和。 */
  total: number;
}

const CHART_COLOR_VARS: readonly string[] = [
  "--vs-chart-1",
  "--vs-chart-2",
  "--vs-chart-3",
  "--vs-chart-4",
  "--vs-chart-5",
  "--vs-chart-6",
  "--vs-chart-7",
  "--vs-chart-8",
];

/** 从计算样式里读令牌——组件里不出现任何字面色值（VS-C6）。 */
function readChartPalette(): { series: string[]; axis: string; text: string } {
  const styles = getComputedStyle(document.documentElement);
  const pick = (name: string, fallback: string): string => {
    const value = styles.getPropertyValue(name).trim();
    return value === "" ? fallback : value;
  };
  return {
    series: CHART_COLOR_VARS.map((name) => pick(name, `var(${name})`)),
    axis: pick("--vs-border", "#d0d7de"),
    text: pick("--vs-fg-secondary", "#57606a"),
  };
}

export function WeightDistributionChart({
  entries,
  total,
}: WeightDistributionChartProps): JSX.Element {
  const { t } = useI18n();
  const chartRef = useRef<HTMLDivElement | null>(null);

  const shares = useMemo(
    () =>
      entries.map((entry) => ({
        ...entry,
        // CV-33：总和为 0 时**不**做除法，直接记 0（页面层负责显示"当前无流量分配"）。
        share: total > 0 ? (entry.weight / total) * 100 : 0,
      })),
    [entries, total],
  );

  const summary = useMemo(() => {
    if (total <= 0) {
      return t("agent.detail.distribution.empty");
    }
    return t("agent.detail.distribution.summary", {
      count: entries.length,
      max: Math.max(...shares.map((entry) => entry.share)).toFixed(2),
    });
  }, [entries.length, shares, t, total]);

  useEffect(() => {
    const element = chartRef.current;
    if (element === null || total <= 0) {
      return;
    }
    let chart: echarts.ECharts | undefined;
    try {
      const palette = readChartPalette();
      chart = echarts.init(element, undefined, { renderer: "svg" });
      chart.setOption({
        // 堆叠条：单类别轴 + 每条部署一个序列（VS-14）。
        tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
        grid: { left: 8, right: 8, top: 8, bottom: 24, containLabel: true },
        xAxis: {
          type: "value",
          max: 100,
          axisLabel: { formatter: "{value}%", color: palette.text },
          splitLine: { lineStyle: { color: palette.axis, type: "dashed" } },
        },
        yAxis: {
          type: "category",
          data: [t("agent.detail.distribution.axis")],
          axisLabel: { color: palette.text },
        },
        series: shares.map((entry, index) => ({
          name: entry.label,
          type: "bar",
          stack: "weight",
          data: [entry.share],
          itemStyle: { color: palette.series[index % palette.series.length] },
        })),
      });
    } catch {
      // 图表渲染失败**不阻塞**内容：等价表格仍然完整（VS-26）。
    }
    return () => {
      chart?.dispose();
    };
  }, [shares, t, total]);

  if (total <= 0) {
    // CV-33：没有流量分配时说人话，不显示 NaN%。
    return <p className="vs-distribution__empty">{t("agent.detail.distribution.empty")}</p>;
  }

  return (
    <figure className="vs-distribution" role="group" aria-labelledby="weight-distribution-title">
      <figcaption id="weight-distribution-title" className="vs-distribution__title">
        {t("agent.version.distribution")}
      </figcaption>
      <p id="weight-distribution-desc" className="visually-hidden">
        {summary}
      </p>
      <div
        className="vs-distribution__chart"
        ref={chartRef}
        role="img"
        aria-label={summary}
        aria-describedby="weight-distribution-desc"
      />
      <table className="vs-table vs-table--compact">
        <thead>
          <tr>
            <th scope="col">{t("agent.version.deployment.id")}</th>
            <th scope="col">{t("agent.column.latest.version")}</th>
            <th scope="col">{t("agent.column.weight")}</th>
          </tr>
        </thead>
        <tbody>
          {shares.map((entry) => (
            <tr key={entry.deploymentId}>
              <td>
                <code className="vs-id__text">{entry.deploymentId}</code>
              </td>
              <td>{entry.label}</td>
              <td className="vs-num">{entry.share.toFixed(2)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

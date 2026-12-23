/**
 * 控制台的格式化层。
 *
 * ## 为什么单独一层
 *
 * `docs/platform/console-views.md` §2.5 规定了「同一字段在全局只有一种画法」，
 * §2.4 规定了「0 与缺失必须可区分」（规则 CV-06）。这两条都是**全局**约束，
 * 所以格式化必须收敛到一个模块——否则每个组件各写一遍 `x ?? "—"`，很快就会
 * 出现某个页面把 0 渲染成 `—` 的破窗。
 *
 * ## 约束
 *
 * - 本模块**不做业务口径换算**（CV-01）：`error_rate` 的百分比形态由后端给定，
 *   这里只做呈现；`weight` 的换算分母取自 openapi schema 的上界
 *   （CV-11，生成物见 `src/generated/limits.ts`），是一个**契约常量**而非业务口径。
 * - 标识符（ID、时间戳、枚举值）不做本地化变换（VS-28）。
 */

import { DEPLOYMENT_WEIGHT_MAX } from "../generated/limits";

/** 缺省呈现符（em dash）。 */
export const MISSING_VALUE = "—";

/**
 * 缺省呈现：null / undefined / 空串 → `—`。
 *
 * **0 必须原样返回**（CV-06）：0 是有效值，与"没有这个数据"是不同的事。
 */
export function formatMissing(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return MISSING_VALUE;
  }
  return String(value);
}

/**
 * ID 截断：前 8 字符 + `…` + 后 4 字符（console-views §2.5）。
 *
 * 短 ID 原样返回——截断比原值还长时反而丢信息。
 */
export function formatId(id: string | null | undefined): string {
  if (id === null || id === undefined || id === "") {
    return MISSING_VALUE;
  }
  if (id.length <= 12) {
    return id;
  }
  return `${id.slice(0, 8)}…${id.slice(-4)}`;
}

/**
 * 耗时：`duration_ms` < 1000 显示 `N ms`，>= 1000 显示 `N.NN s`（§2.5）。
 */
export function formatDurationMs(durationMs: number | null | undefined): string {
  if (durationMs === null || durationMs === undefined || Number.isNaN(durationMs)) {
    return MISSING_VALUE;
  }
  if (durationMs < 1000) {
    return `${durationMs} ms`;
  }
  return `${(durationMs / 1000).toFixed(2)} s`;
}

/**
 * 比例：百分比，两位小数（§2.5）。
 */
export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return MISSING_VALUE;
  }
  return `${value.toFixed(2)}%`;
}

/**
 * 灰度权重：满量程取 openapi schema 的 `maximum`，展示为百分比（§2.5 / §13.4）。
 *
 * 分母**不是**这里写的字面量——它由 `tools/codegen/console-limits.ts` 从
 * `docs/contracts/openapi.yaml` 的 `DeploymentUpdate.weight.maximum` 生成
 * （规则 CV-11：取值范围必须从 schema 读，不得硬编码）。
 * 一旦真源改了上界，`pnpm codegen` 会带着这里一起改；
 * 忘了跑 codegen 会在 `pnpm codegen:check` 门禁上失败，而不是悄悄放行越界值。
 */
export const WEIGHT_SCALE = DEPLOYMENT_WEIGHT_MAX;

export function formatWeight(weight: number | null | undefined): string {
  if (weight === null || weight === undefined || Number.isNaN(weight)) {
    return MISSING_VALUE;
  }
  return `${((weight / WEIGHT_SCALE) * 100).toFixed(2)}%`;
}

export interface DateTimeFormatOptions {
  /** BCP 47 语言标签，默认 `zh-CN`。 */
  locale?: string;
  /** IANA 时区名，缺省为浏览器本地时区（console-views §2.5）。 */
  timeZone?: string;
}

/**
 * 时间：本地时区 `YYYY-MM-DD HH:mm:ss`（§2.5）。
 *
 * 用 `formatToParts` 拼装而不是 `toLocaleString`，是为了让**分隔符固定**——
 * 不同 locale 的 `toLocaleString` 会给出不同的日期顺序，表格里会很难扫读。
 */
export function formatDateTime(
  value: string | null | undefined,
  options: DateTimeFormatOptions = {},
): string {
  if (value === null || value === undefined || value === "") {
    return MISSING_VALUE;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return MISSING_VALUE;
  }
  const formatter = new Intl.DateTimeFormat(options.locale ?? "zh-CN", {
    timeZone: options.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(parsed);
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")}:${pick("second")}`;
}

/**
 * 智能体显示名：`display_name` 优先，缺失回落 `name`（console-views §2.5）。
 */
export function formatAgentName(
  displayName: string | null | undefined,
  name: string | null | undefined,
): string {
  const candidate = displayName ?? "";
  if (candidate !== "") {
    return candidate;
  }
  return name ?? MISSING_VALUE;
}

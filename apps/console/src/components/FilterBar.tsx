/**
 * 通用筛选条零件。
 *
 * ## 为什么抽出来
 *
 * 后面还有十来个列表视图（审计 / 告警 / 告警规则 / 编排 / 成员 / 环境……），
 * 它们的筛选条形状完全一样：**几个文本框 + 几个下拉 + 一个时间范围 + 一个清除按钮**。
 * 每个视图各写一遍 `label` + `input` 会让"服务端筛选"这条规则（CV-05）
 * 在十个地方各写一次，改起来必然漏。
 *
 * ## 规则
 *
 * - **CV-05**：筛选一律在**服务端**执行。这里只负责收集条件，
 *   由页面翻译成契约里的查询参数。
 * - **VS-29**：所有文案经 `t()` 取；**下拉选项**经 `t.enum()` 取（VS-27）。
 */
import type { ReactNode } from "react";

import { useI18n } from "../i18n/I18nContext";

export interface FilterBarProps {
  /** 是否有任何筛选条件生效（决定"清除筛选条件"按钮是否可点）。 */
  readonly active: boolean;
  readonly onReset: () => void;
  readonly children: ReactNode;
}

/** 筛选条容器。 */
export function FilterBar({ active, onReset, children }: FilterBarProps): JSX.Element {
  const { t } = useI18n();
  return (
    <section className="vs-filters" aria-label={t("common.filter")}>
      {children}
      <button
        type="button"
        className="vs-button vs-button--ghost"
        disabled={!active}
        onClick={onReset}
      >
        {t("common.clear.filters")}
      </button>
    </section>
  );
}

export interface TextFilterProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly placeholder?: string;
}

/** 文本筛选框。 */
export function TextFilter({
  id,
  label,
  value,
  onChange,
  placeholder,
}: TextFilterProps): JSX.Element {
  return (
    <label className="vs-field" htmlFor={id}>
      <span className="vs-field__label">{label}</span>
      <input
        id={id}
        className="vs-input"
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </label>
  );
}

export interface SelectFilterProps {
  readonly id: string;
  readonly label: string;
  /** 当前值；空串表示"全部"。 */
  readonly value: string;
  readonly options: readonly string[];
  readonly onChange: (next: string) => void;
  /**
   * 选项的显示方式。
   *
   * 默认按**枚举映射表**取文案（VS-27）；传 `raw` 则原样显示
   * （用于"动作码"这类**不是**枚举、而是自由标识符的取值）。
   */
  readonly display?: "enum" | "raw";
  readonly enumNamespace?: string;
}

/** 下拉筛选框。 */
export function SelectFilter({
  id,
  label,
  value,
  options,
  onChange,
  display = "enum",
  enumNamespace,
}: SelectFilterProps): JSX.Element {
  const { t } = useI18n();
  const render = (option: string): string =>
    display === "raw" || enumNamespace === undefined ? option : t.enum(enumNamespace, option);

  return (
    <label className="vs-field" htmlFor={id}>
      <span className="vs-field__label">{label}</span>
      <select
        id={id}
        className="vs-select"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        <option value="">{t("common.filter.all")}</option>
        {options.map((option) => (
          <option value={option} key={option}>
            {render(option)}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface DateFilterProps {
  readonly id: string;
  readonly label: string;
  /** 本地时间字符串（`datetime-local` 的取值形如 `2026-12-12T08:00`）。 */
  readonly value: string;
  readonly onChange: (next: string) => void;
}

/**
 * 时间范围筛选框。
 *
 * 输入给的是**本地**时间（用户看到的时区），页面负责一次性换算成 UTC ISO 串
 * 再发给服务端——契约里的 `range_start` / `range_end` 是 ISO 8601 **时刻**。
 */
export function DateFilter({ id, label, value, onChange }: DateFilterProps): JSX.Element {
  return (
    <label className="vs-field" htmlFor={id}>
      <span className="vs-field__label">{label}</span>
      <input
        id={id}
        className="vs-input"
        type="datetime-local"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </label>
  );
}

/**
 * 把 `datetime-local` 的本地时间串转成 UTC ISO 串。
 *
 * 非法输入返回 `undefined`——那等价于"没填这个条件"，而不是一个会
 * 让服务端报 `10001` 的坏参数。
 */
export function toUtcIso(local: string): string | undefined {
  if (local === "") {
    return undefined;
  }
  const parsed = new Date(local);
  if (Number.isNaN(parsed.getTime())) {
    return undefined;
  }
  return parsed.toISOString();
}

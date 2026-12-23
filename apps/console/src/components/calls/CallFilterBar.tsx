/**
 * V-05 调用记录页的筛选条。
 *
 * 规则：
 * - **CV-05**：筛选在**服务端**执行——这里只负责把条件收集成查询参数。
 *   参数名与 openapi.yaml 一致（`agent_id` / `capability` / `result` /
 *   `call_kind` / `range_start` / `range_end`）；未知参数后端一律 `10001`。
 * - **CV-20a**：**不提供**"按调用方筛选"的输入框。调用流水的数据范围由服务端
 *   按 `caller_id = ctx.subject` 收口（`invoker` 角色），客户端参数覆盖不了，
 *   给了就是一个必然无效的控件。
 * - **CV-19**：`call_kind = debug` 的记录默认隐藏，用"包含调试调用"开关放开。
 */
import type { CallKind, CallOutcome } from "../../api/calls";
import { useI18n } from "../../i18n/I18nContext";

export interface CallFiltersState {
  agentId: string;
  capability: string;
  result: CallOutcome | "";
  callKind: CallKind | "";
  /** 本地时间字符串（`datetime-local` 的取值形如 `2026-12-12T08:00`）。 */
  rangeStart: string;
  /** 本地时间字符串。 */
  rangeEnd: string;
}

export const EMPTY_FILTERS: CallFiltersState = {
  agentId: "",
  capability: "",
  result: "",
  callKind: "",
  rangeStart: "",
  rangeEnd: "",
};

export interface CallFilterBarProps {
  filters: CallFiltersState;
  /** 是否包含调试调用（CV-19）。 */
  readonly includeDebug: boolean;
  /** 是否有任何**服务端**筛选条件生效（决定空态是"筛选空"还是"真空"）。 */
  readonly active: boolean;
  readonly onFiltersChange: (next: CallFiltersState) => void;
  readonly onIncludeDebugChange: (next: boolean) => void;
  readonly onReset: () => void;
}

const RESULT_OPTIONS: readonly CallOutcome[] = [
  "success",
  "biz_error",
  "timeout",
  "rejected",
  "adapter_error",
  "platform_error",
];

const KIND_OPTIONS: readonly CallKind[] = ["invoke", "stream", "async", "debug", "orchestration"];

export function CallFilterBar({
  filters,
  includeDebug,
  active,
  onFiltersChange,
  onIncludeDebugChange,
  onReset,
}: CallFilterBarProps): JSX.Element {
  const { t } = useI18n();

  // 显式按 `debug` 筛选时，"包含调试调用"不再是可选项——否则用户会得到一个
  // 自己看不见结果的筛选条件。锁定为开启并禁用开关。
  const debugLocked = filters.callKind === "debug";

  return (
    <section className="vs-filters" aria-label={t("common.filter")}>
      <label className="vs-field" htmlFor="call-filter-agent">
        <span className="vs-field__label">{t("call.list.filter.agent")}</span>
        <input
          id="call-filter-agent"
          className="vs-input"
          type="text"
          value={filters.agentId}
          onChange={(event) => {
            onFiltersChange({ ...filters, agentId: event.target.value });
          }}
        />
      </label>

      <label className="vs-field" htmlFor="call-filter-capability">
        <span className="vs-field__label">{t("call.list.filter.capability")}</span>
        <input
          id="call-filter-capability"
          className="vs-input"
          type="text"
          value={filters.capability}
          onChange={(event) => {
            onFiltersChange({ ...filters, capability: event.target.value });
          }}
        />
      </label>

      <label className="vs-field" htmlFor="call-filter-result">
        <span className="vs-field__label">{t("call.list.filter.result")}</span>
        <select
          id="call-filter-result"
          className="vs-select"
          value={filters.result}
          onChange={(event) => {
            onFiltersChange({ ...filters, result: event.target.value as CallOutcome | "" });
          }}
        >
          <option value="">{t("call.list.filter.all")}</option>
          {RESULT_OPTIONS.map((option) => (
            <option value={option} key={option}>
              {t.enum("call_outcome", option)}
            </option>
          ))}
        </select>
      </label>

      <label className="vs-field" htmlFor="call-filter-kind">
        <span className="vs-field__label">{t("call.list.filter.kind")}</span>
        <select
          id="call-filter-kind"
          className="vs-select"
          value={filters.callKind}
          onChange={(event) => {
            onFiltersChange({ ...filters, callKind: event.target.value as CallKind | "" });
          }}
        >
          <option value="">{t("call.list.filter.all")}</option>
          {KIND_OPTIONS.map((option) => (
            <option value={option} key={option}>
              {t.enum("call_kind", option)}
            </option>
          ))}
        </select>
      </label>

      <label className="vs-field" htmlFor="call-filter-range-start">
        <span className="vs-field__label">{t("call.list.filter.range.start")}</span>
        <input
          id="call-filter-range-start"
          className="vs-input"
          type="datetime-local"
          value={filters.rangeStart}
          onChange={(event) => {
            onFiltersChange({ ...filters, rangeStart: event.target.value });
          }}
        />
      </label>

      <label className="vs-field" htmlFor="call-filter-range-end">
        <span className="vs-field__label">{t("call.list.filter.range.end")}</span>
        <input
          id="call-filter-range-end"
          className="vs-input"
          type="datetime-local"
          value={filters.rangeEnd}
          onChange={(event) => {
            onFiltersChange({ ...filters, rangeEnd: event.target.value });
          }}
        />
      </label>

      <label className="vs-checkbox">
        <input
          type="checkbox"
          checked={includeDebug || debugLocked}
          disabled={debugLocked}
          onChange={(event) => {
            onIncludeDebugChange(event.target.checked);
          }}
        />
        <span>{t("call.list.include.debug")}</span>
      </label>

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

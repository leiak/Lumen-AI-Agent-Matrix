/**
 * V-02 的筛选条。
 *
 * 规则：
 * - **CV-05**：筛选在**服务端**执行——这里只负责把条件收集成查询参数，
 *   前端不做本地过滤（那会让"筛选后为空"与"项目为空"混淆，VS-19）。
 * - 参数名与 openapi.yaml 一致（`keyword` / `status` / `runtime_status` /
 *   `type` / `tag` / `environment`）；未知参数后端一律 `10001`。
 */
import type { AgentStatus, AgentType, RuntimeStatus } from "../../api/agents";
import { useI18n } from "../../i18n/I18nContext";

export interface AgentFiltersState {
  status: AgentStatus | "";
  runtimeStatus: RuntimeStatus | "";
  type: AgentType | "";
  tag: string;
  environment: string;
}

export const EMPTY_FILTERS: AgentFiltersState = {
  status: "",
  runtimeStatus: "",
  type: "",
  tag: "",
  environment: "",
};

export interface FilterBarProps {
  filters: AgentFiltersState;
  keyword: string;
  readonly onFiltersChange: (next: AgentFiltersState) => void;
  readonly onKeywordChange: (keyword: string) => void;
  readonly onReset: () => void;
  /** 是否有任何筛选条件生效（决定空态是"筛选空"还是"真空"）。 */
  active: boolean;
}

const STATUS_OPTIONS: readonly AgentStatus[] = ["active", "archived", "deleted"];
const RUNTIME_STATUS_OPTIONS: readonly RuntimeStatus[] = [
  "online",
  "degraded",
  "offline",
  "disabled",
  "unknown",
];
const TYPE_OPTIONS: readonly AgentType[] = [
  "llm_agent",
  "workflow_agent",
  "api_agent",
  "rpa_agent",
  "human_agent",
  "tool_agent",
];

export function FilterBar({
  filters,
  keyword,
  onFiltersChange,
  onKeywordChange,
  onReset,
  active,
}: FilterBarProps): JSX.Element {
  const { t } = useI18n();

  return (
    <section className="vs-filters" aria-label={t("common.filter")}>
      <label className="vs-field" htmlFor="agent-filter-keyword">
        <span className="vs-field__label">{t("agent.list.keyword")}</span>
        <input
          id="agent-filter-keyword"
          className="vs-input"
          type="search"
          placeholder={t("agent.list.keyword.placeholder")}
          value={keyword}
          onChange={(event) => {
            onKeywordChange(event.target.value);
          }}
        />
      </label>

      <label className="vs-field" htmlFor="agent-filter-status">
        <span className="vs-field__label">{t("agent.list.filter.status")}</span>
        <select
          id="agent-filter-status"
          className="vs-select"
          value={filters.status}
          onChange={(event) => {
            onFiltersChange({ ...filters, status: event.target.value as AgentStatus | "" });
          }}
        >
          <option value="">{t("agent.list.filter.all")}</option>
          {STATUS_OPTIONS.map((option) => (
            <option value={option} key={option}>
              {t.enum("status", option)}
            </option>
          ))}
        </select>
      </label>

      <label className="vs-field" htmlFor="agent-filter-runtime-status">
        <span className="vs-field__label">{t("agent.list.filter.runtime.status")}</span>
        <select
          id="agent-filter-runtime-status"
          className="vs-select"
          value={filters.runtimeStatus}
          onChange={(event) => {
            onFiltersChange({
              ...filters,
              runtimeStatus: event.target.value as RuntimeStatus | "",
            });
          }}
        >
          <option value="">{t("agent.list.filter.all")}</option>
          {RUNTIME_STATUS_OPTIONS.map((option) => (
            <option value={option} key={option}>
              {t.enum("runtime_status", option)}
            </option>
          ))}
        </select>
      </label>

      <label className="vs-field" htmlFor="agent-filter-type">
        <span className="vs-field__label">{t("agent.list.filter.type")}</span>
        <select
          id="agent-filter-type"
          className="vs-select"
          value={filters.type}
          onChange={(event) => {
            onFiltersChange({ ...filters, type: event.target.value as AgentType | "" });
          }}
        >
          <option value="">{t("agent.list.filter.all")}</option>
          {TYPE_OPTIONS.map((option) => (
            <option value={option} key={option}>
              {t.enum("type", option)}
            </option>
          ))}
        </select>
      </label>

      <label className="vs-field" htmlFor="agent-filter-tag">
        <span className="vs-field__label">{t("agent.list.filter.tag")}</span>
        <input
          id="agent-filter-tag"
          className="vs-input"
          type="text"
          value={filters.tag}
          onChange={(event) => {
            onFiltersChange({ ...filters, tag: event.target.value });
          }}
        />
      </label>

      <label className="vs-field" htmlFor="agent-filter-environment">
        <span className="vs-field__label">{t("agent.list.filter.environment")}</span>
        <input
          id="agent-filter-environment"
          className="vs-input"
          type="text"
          value={filters.environment}
          onChange={(event) => {
            onFiltersChange({ ...filters, environment: event.target.value });
          }}
        />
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

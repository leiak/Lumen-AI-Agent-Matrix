/**
 * V-02 智能体列表页。
 *
 * 真源：`docs/platform/console-views.md` §4（列定义 / 行操作 / 筛选）、
 * `docs/platform/console-visual-spec.md`（VS-05 / VS-17 / VS-19 / VS-20 /
 * VS-21 / VS-22 / VS-23 / VS-25）。
 *
 * ## 三条贯穿全页的规则
 *
 * 1. **CV-05**：筛选与分页都在**服务端**。前端只把条件翻译成查询参数，
 *    绝不拉全量再本地过滤——否则"筛选后为空"和"项目本来就没有"会变成同一个画面。
 * 2. **CV-10**：写操作**不做乐观更新**。成功后一律 `invalidateQueries` 重拉列表。
 *    观测态由服务端 Health Evaluator 裁决，前端乐观值必然对不上。
 * 3. **CV-09**：默认可见列是 1..11，其余进「列设置」。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";

import {
  type AgentListQuery,
  type AgentSummary,
  type RuntimeStatus,
  deleteAgent,
  disableDeployment,
  enableDeployment,
  listAgents,
  setAgentOffline,
  updateAgent,
  updateDeployment,
} from "../api/agents";
import { useApiClient } from "../api/ApiContext";
import { IdCell } from "../components/IdCell";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { Pagination } from "../components/Pagination";
import { StatusBadge } from "../components/StatusBadge";
import { AgentRowActions, type AgentRowAction } from "../components/agent/AgentRowActions";
import { AGENT_COLUMNS, DEFAULT_VISIBLE_COLUMNS } from "../components/agent/columns";
import { ConclusionBar } from "../components/agent/ConclusionBar";
import { type AgentFiltersState, EMPTY_FILTERS, FilterBar } from "../components/agent/FilterBar";
import {
  formatAgentName,
  formatDateTime,
  formatDurationMs,
  formatId,
  formatMissing,
  formatPercent,
  formatWeight,
  MISSING_VALUE,
} from "../format/format";
import { type Translator } from "../i18n";
import { useI18n } from "../i18n/I18nContext";

/** 关键字输入的防抖窗口（毫秒）。 */
const KEYWORD_DEBOUNCE_MS = 250;

export function AgentListPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { t } = useI18n();

  const [filters, setFilters] = useState<AgentFiltersState>(EMPTY_FILTERS);
  const [keywordInput, setKeywordInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [visibleColumns, setVisibleColumns] = useState<readonly number[]>(DEFAULT_VISIBLE_COLUMNS);

  // 关键字防抖：每敲一个字母都打一次接口既吵又慢（VS-05 的一屏一结论也要求稳定）。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setKeyword(keywordInput.trim());
    }, KEYWORD_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [keywordInput]);

  const queryParams = useMemo<AgentListQuery>(() => {
    const params: AgentListQuery = { page, page_size: pageSize };
    if (keyword !== "") {
      params.keyword = keyword;
    }
    if (filters.status !== "") {
      params.status = filters.status;
    }
    if (filters.runtimeStatus !== "") {
      params.runtime_status = filters.runtimeStatus;
    }
    if (filters.type !== "") {
      params.type = filters.type;
    }
    if (filters.tag.trim() !== "") {
      params.tag = filters.tag.trim();
    }
    if (filters.environment.trim() !== "") {
      params.environment = filters.environment.trim();
    }
    return params;
  }, [page, pageSize, keyword, filters]);

  const query = useQuery({
    queryKey: ["agents", projectId, queryParams],
    queryFn: ({ signal }) => listAgents(client, projectId, queryParams, signal),
    // VS-21：翻页 / 改筛选时保留旧数据，避免整页闪成骨架屏。
    placeholderData: (previous) => previous,
  });

  const rows = query.data?.items ?? [];

  const filtersActive =
    keyword !== "" ||
    filters.status !== "" ||
    filters.runtimeStatus !== "" ||
    filters.type !== "" ||
    filters.tag.trim() !== "" ||
    filters.environment.trim() !== "";

  /**
   * 写操作。
   *
   * **不做乐观更新**（CV-10）：成功后 `invalidateQueries` 让列表重新取数。
   */
  const mutation = useMutation({
    mutationFn: (input: { agentId: string; run: () => Promise<unknown> }) => input.run(),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["agents", projectId] });
    },
  });

  const runAction = (agent: AgentSummary, action: AgentRowAction): void => {
    const deploymentId = agent.deployment_id ?? "";
    mutation.mutate({
      agentId: agent.id,
      run: async () => {
        switch (action.kind) {
          case "enable":
            return enableDeployment(client, projectId, agent.id, deploymentId);
          case "disable":
            return disableDeployment(client, projectId, agent.id, deploymentId);
          case "offline":
            return setAgentOffline(client, projectId, agent.id, true);
          case "online":
            return setAgentOffline(client, projectId, agent.id, false);
          case "weight":
            return updateDeployment(client, projectId, agent.id, deploymentId, {
              weight: action.weight,
            });
          case "edit":
            return updateAgent(client, projectId, agent.id, action.patch);
          case "delete":
            return deleteAgent(client, projectId, agent.id);
          default:
            throw new Error("未知操作");
        }
      },
    });
  };

  const resetFilters = (): void => {
    setFilters(EMPTY_FILTERS);
    setKeywordInput("");
    setKeyword("");
    setPage(1);
  };

  const shownColumns = AGENT_COLUMNS.filter((column) => visibleColumns.includes(column.index));

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">{t("agent.list.title")}</h1>
        <p className="vs-page__subtitle">{t("agent.list.subtitle")}</p>
      </header>

      <ConclusionBar
        items={rows}
        onFocus={(runtimeStatus: RuntimeStatus) => {
          setFilters({ ...filters, runtimeStatus });
          setPage(1);
        }}
      />

      <FilterBar
        filters={filters}
        keyword={keywordInput}
        active={filtersActive}
        onFiltersChange={(next) => {
          setFilters(next);
          setPage(1);
        }}
        onKeywordChange={(next) => {
          setKeywordInput(next);
          setPage(1);
        }}
        onReset={resetFilters}
      />

      {mutation.isError ? (
        <ErrorState error={mutation.error} onRetry={() => mutation.reset()} />
      ) : null}

      {query.isError ? (
        <ErrorState
          error={query.error}
          level="page"
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isPending ? <SkeletonRows rows={6} columns={shownColumns.length} /> : null}

      {query.isSuccess ? (
        rows.length === 0 ? (
          <EmptyState
            variant={filtersActive ? "filtered" : "empty"}
            title={filtersActive ? t("agent.list.empty.filtered") : t("agent.list.empty.project")}
            description={
              filtersActive
                ? t("agent.list.empty.filtered.hint")
                : t("agent.list.empty.project.hint")
            }
          />
        ) : (
          <>
            <div className="vs-table-wrapper">
              <table className="vs-table">
                <caption className="visually-hidden">{t("agent.list.title")}</caption>
                <thead>
                  <tr>
                    {shownColumns.map((column) => (
                      <th scope="col" key={column.index} className="vs-table__th">
                        {t(column.labelKey)}
                      </th>
                    ))}
                    <th scope="col" className="vs-table__th vs-table__th--actions">
                      <span className="visually-hidden">{t("common.actions")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((agent) => (
                    <tr key={`${agent.id}:${agent.deployment_id ?? ""}`}>
                      {shownColumns.map((column) => (
                        <td className="vs-table__td" key={column.index}>
                          {renderCell(column.index, agent, projectId, t)}
                        </td>
                      ))}
                      <td className="vs-table__td vs-table__td--actions">
                        <AgentRowActions
                          agent={agent}
                          siblings={rows}
                          detailHref={`/projects/${projectId}/agents/${agent.id}`}
                          busy={mutation.isPending && mutation.variables?.agentId === agent.id}
                          onAction={(action) => {
                            runAction(agent, action);
                          }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <Pagination
              page={query.data?.page ?? page}
              pageSize={query.data?.page_size ?? pageSize}
              total={query.data?.total ?? 0}
              hasNext={query.data?.has_next ?? false}
              onPageChange={(next) => {
                setPage(next);
              }}
              onPageSizeChange={(next) => {
                setPageSize(next);
                setPage(1);
              }}
            />

            <ColumnSettings visibleColumns={visibleColumns} onChange={setVisibleColumns} />
          </>
        )
      ) : null}
    </div>
  );
}

/**
 * 单元格渲染。
 *
 * 每一列都走 §4.1 的字段路径；缺失值统一渲染成弱化的 em dash（CV-06）。
 *
 * `t` 由调用方（组件体内）传入——`renderCell` 不是组件，不能在里面调 Hook。
 */
function renderCell(
  index: number,
  agent: AgentSummary,
  projectId: string,
  t: Translator,
): JSX.Element {
  switch (index) {
    case 1:
      return (
        <Link className="vs-link" to={`/projects/${projectId}/agents/${agent.id}`}>
          {formatAgentName(agent.display_name, agent.name)}
        </Link>
      );
    case 2:
      return <Cell text={t.enum("type", agent.type)} />;
    case 3:
      return <StatusBadge kind="expected" namespace="status" value={agent.status ?? "unknown"} />;
    case 4:
      return (
        <StatusBadge kind="observed" namespace="runtime_status" value={agent.runtime_status} />
      );
    case 5:
      return <Cell text={formatMissing(agent.latest_version)} />;
    case 6:
      return <Cell text={formatWeight(agent.weight)} numeric />;
    case 7:
      return <Cell text={formatMissing(agent.qps)} numeric />;
    case 8:
      return <Cell text={formatPercent(agent.error_rate)} numeric />;
    case 9:
      return <Cell text={formatDurationMs(agent.p99_latency_ms)} numeric />;
    case 10:
      return <Cell text={formatDateTime(agent.last_heartbeat_at)} />;
    case 11:
      return <Cell text={formatMissing(agent.owner_team)} />;
    case 12:
      return <TagList tags={agent.tags} />;
    case 13:
      return <Cell text={formatMissing(agent.description)} />;
    case 14:
      return <Cell text={formatMissing(agent.vendor)} />;
    case 15:
      return <Cell text={formatId(agent.environment_id)} />;
    case 16:
      return <IdCell value={agent.deployment_id} />;
    case 17:
      return <IdCell value={agent.version_id} />;
    case 18:
      return <IdCell value={agent.id} />;
    case 19:
      return <Cell text={formatMissing(agent.name)} />;
    default:
      return <Cell text={MISSING_VALUE} />;
  }
}

/**
 * 缺失值 → 弱化的 em dash。
 *
 * **0 必须原样渲染**（CV-06）：`formatMissing(0)` 返回 `"0"`，不会走到这里。
 */
function Cell({ text, numeric = false }: { text: string; numeric?: boolean }): JSX.Element {
  if (text === MISSING_VALUE) {
    return <span className="vs-muted">{MISSING_VALUE}</span>;
  }
  return <span className={numeric ? "vs-num" : undefined}>{text}</span>;
}

function TagList({ tags }: { tags: readonly string[] | undefined }): JSX.Element {
  const { t } = useI18n();
  if (tags === undefined || tags.length === 0) {
    return <span className="vs-muted">{MISSING_VALUE}</span>;
  }
  return (
    <span className="vs-tags">
      {tags.map((tag) => (
        <span className="vs-tag" key={tag}>
          {tag}
        </span>
      ))}
      <span className="visually-hidden">{t("agent.detail.tags")}</span>
    </span>
  );
}

/** 列设置（CV-09）：默认可见列是 1..11，其余按需开启。 */
function ColumnSettings({
  visibleColumns,
  onChange,
}: {
  visibleColumns: readonly number[];
  onChange: (next: readonly number[]) => void;
}): JSX.Element {
  const { t } = useI18n();
  return (
    <details className="vs-column-settings">
      <summary className="vs-column-settings__summary">{t("common.columns")}</summary>
      <div className="vs-column-settings__body">
        {AGENT_COLUMNS.map((column) => (
          <label className="vs-checkbox" key={column.index}>
            <input
              type="checkbox"
              checked={visibleColumns.includes(column.index)}
              onChange={(event) => {
                const next = event.target.checked
                  ? [...visibleColumns, column.index].sort((a, b) => a - b)
                  : visibleColumns.filter((index) => index !== column.index);
                onChange(next);
              }}
            />
            <span>{t(column.labelKey)}</span>
          </label>
        ))}
      </div>
    </details>
  );
}

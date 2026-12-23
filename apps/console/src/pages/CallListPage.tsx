/**
 * V-05 调用记录页。
 *
 * 真源：`docs/platform/console-views.md` §7.1（列定义 / 筛选 / CV-19 / CV-20 /
 * CV-20a）、`docs/platform/console-visual-spec.md`（VS-05 / VS-17 / VS-19 /
 * VS-20 / VS-21 / VS-22 / VS-23 / VS-25）。
 *
 * ## 贯穿全页的四条规则
 *
 * 1. **CV-05**：筛选与分页都在**服务端**。前端只把条件翻译成查询参数，
 *    绝不拉全量再本地过滤——否则"筛选后为空"和"项目本来就没有"会变成同一个画面。
 * 2. **CV-19**：`call_kind = debug` 的记录默认**隐藏**，用"包含调试调用"放开。
 *    注意这里有一个**契约层面的限制**：`call_kind` 是单值条件，服务端没有
 *    "排除 debug"这种查询参数，所以排除只能发生在**当前页**上——页面必须把
 *    这个口径说清楚，不能让人以为筛掉了全量。
 * 3. **CV-20**：`biz_code` 与 `http_status` **分两列**，不合并成"状态码"。
 * 4. **CV-20a**：**不提供**"按调用方筛选"的输入框——那个条件在契约里不存在
 *    （调用流水的数据范围由服务端按 `caller_id = ctx.subject` 收口）。
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { type CallListQuery, type CallOutcome, type CallRecord, listCalls } from "../api/calls";
import { useApiClient } from "../api/ApiContext";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { Pagination } from "../components/Pagination";
import { CallBadge } from "../components/calls/CallBadge";
import { CallConclusionBar } from "../components/calls/CallConclusionBar";
import {
  type CallFiltersState,
  CallFilterBar,
  EMPTY_FILTERS,
} from "../components/calls/CallFilterBar";
import { CALL_COLUMNS, DEFAULT_VISIBLE_COLUMNS } from "../components/calls/columns";
import {
  formatDateTime,
  formatDurationMs,
  formatId,
  formatMissing,
  MISSING_VALUE,
} from "../format/format";
import { useI18n } from "../i18n/I18nContext";

/** 自由文本筛选的防抖窗口（毫秒）。 */
const TEXT_DEBOUNCE_MS = 250;

export function CallListPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const { t } = useI18n();

  const [filters, setFilters] = useState<CallFiltersState>(EMPTY_FILTERS);
  const [includeDebug, setIncludeDebug] = useState(false);
  const [debouncedText, setDebouncedText] = useState({ agentId: "", capability: "" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [visibleColumns, setVisibleColumns] = useState<readonly number[]>(DEFAULT_VISIBLE_COLUMNS);

  // 自由文本条件防抖：每敲一个字母都打一次接口既吵又慢。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedText({
        agentId: filters.agentId.trim(),
        capability: filters.capability.trim(),
      });
    }, TEXT_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [filters.agentId, filters.capability]);

  const queryParams = useMemo<CallListQuery>(() => {
    const params: CallListQuery = { page, page_size: pageSize };
    if (debouncedText.agentId !== "") {
      params.agent_id = debouncedText.agentId;
    }
    if (debouncedText.capability !== "") {
      params.capability = debouncedText.capability;
    }
    if (filters.result !== "") {
      params.result = filters.result;
    }
    if (filters.callKind !== "") {
      params.call_kind = filters.callKind;
    }
    const start = toUtcIso(filters.rangeStart);
    if (start !== undefined) {
      params.range_start = start;
    }
    const end = toUtcIso(filters.rangeEnd);
    if (end !== undefined) {
      params.range_end = end;
    }
    return params;
  }, [page, pageSize, debouncedText, filters]);

  const query = useQuery({
    queryKey: ["calls", projectId, queryParams],
    queryFn: ({ signal }) => listCalls(client, projectId, queryParams, signal),
    // VS-21：翻页 / 改筛选时保留旧数据，避免整页闪成骨架屏。
    placeholderData: (previous) => previous,
  });

  const items = query.data?.items ?? [];

  /**
   * 调试调用的排除（CV-19）。
   *
   * 服务端的 `call_kind` 是**单值**条件，没有"排除某类型"的语义，
   * 因此排除只能发生在**已取回的这一页**上。显式按 `debug` 筛选时不再排除。
   */
  const debugIncluded = includeDebug || filters.callKind === "debug";
  const rows = debugIncluded ? items : items.filter((item) => item.call_kind !== "debug");

  /** 服务端筛选条件是否生效（决定空态是"筛选空"还是"真空"）。 */
  const filtersActive =
    filters.agentId.trim() !== "" ||
    filters.capability.trim() !== "" ||
    filters.result !== "" ||
    filters.callKind !== "" ||
    filters.rangeStart !== "" ||
    filters.rangeEnd !== "";

  const resetFilters = (): void => {
    setFilters(EMPTY_FILTERS);
    setPage(1);
  };

  const shownColumns = CALL_COLUMNS.filter((column) => visibleColumns.includes(column.index));

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">{t("call.list.title")}</h1>
        <p className="vs-page__subtitle">{t("call.list.subtitle")}</p>
      </header>

      {query.isSuccess && rows.length > 0 ? (
        <CallConclusionBar
          items={rows}
          onFocus={(result: CallOutcome) => {
            setFilters({ ...filters, result });
            setPage(1);
          }}
        />
      ) : null}

      <CallFilterBar
        filters={filters}
        includeDebug={includeDebug}
        active={filtersActive}
        onFiltersChange={(next) => {
          setFilters(next);
          setPage(1);
        }}
        onIncludeDebugChange={(next) => {
          setIncludeDebug(next);
        }}
        onReset={resetFilters}
      />

      {!debugIncluded ? (
        <p className="vs-call-scope" role="note">
          {t("call.list.debug.excluded")}
        </p>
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
          items.length === 0 ? (
            <EmptyState
              variant={filtersActive ? "filtered" : "empty"}
              title={filtersActive ? t("call.list.empty.filtered") : t("call.list.empty.project")}
              description={
                filtersActive
                  ? t("call.list.empty.filtered.hint")
                  : t("call.list.empty.project.hint")
              }
            />
          ) : (
            <EmptyState
              variant="filtered"
              title={t("call.list.debug.only")}
              description={t("call.list.debug.only.hint")}
            />
          )
        ) : (
          <>
            <div className="vs-table-wrapper">
              <table className="vs-table">
                <caption className="visually-hidden">{t("call.list.title")}</caption>
                <thead>
                  <tr>
                    {shownColumns.map((column) => (
                      <th scope="col" key={column.index} className="vs-table__th">
                        {t(column.labelKey)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((record) => (
                    <tr key={record.id}>
                      {shownColumns.map((column) => (
                        <td className="vs-table__td" key={column.index}>
                          {renderCell(column.index, record, projectId)}
                        </td>
                      ))}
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
 * 把 `datetime-local` 的本地时间串转成 UTC ISO 串。
 *
 * 契约里的 `range_start` / `range_end` 是 ISO 8601 时刻（不是日期）。
 * 输入框给的是**本地**时间（用户看到的时区），这里一次性换算，
 * 页面上的"时区提示"说明的就是这次换算。
 */
function toUtcIso(local: string): string | undefined {
  if (local === "") {
    return undefined;
  }
  const parsed = new Date(local);
  if (Number.isNaN(parsed.getTime())) {
    return undefined;
  }
  return parsed.toISOString();
}

/**
 * 单元格渲染。
 *
 * 每一列都走 §7.1 的字段路径；缺失值统一渲染成弱化的 em dash（CV-06），
 * `0` 原样渲染（`biz_code = 0` 表示成功，不是"没有业务码"）。
 */
function renderCell(index: number, record: CallRecord, projectId: string): JSX.Element {
  switch (index) {
    case 1:
      return <Cell text={formatId(record.id)} />;
    case 2:
      // 追踪 ID **不截断**：它是排障时唯一要复制出去的标识，
      // 截断了就没法直接粘到工单里（§7.1 只对调用 ID / 请求 ID 要求等宽截断）。
      return (
        <Link className="vs-link" to={`/projects/${projectId}/calls/${record.trace_id}`}>
          {record.trace_id}
        </Link>
      );
    case 3:
      return <Cell text={formatId(record.request_id)} />;
    case 4:
      return record.agent_id === undefined ? (
        <Cell text={MISSING_VALUE} />
      ) : (
        <Link className="vs-link" to={`/projects/${projectId}/agents/${record.agent_id}`}>
          {formatId(record.agent_id)}
        </Link>
      );
    case 5:
      return <Cell text={formatId(record.version_id)} />;
    case 6:
      return <Cell text={formatId(record.deployment_id)} />;
    case 7:
      return <Cell text={formatId(record.environment_id)} />;
    case 8:
      return <Cell text={formatId(record.project_id)} />;
    case 9:
      return <Cell text={formatMissing(record.capability)} />;
    case 10:
      return <Cell text={formatMissing(record.caller_id)} />;
    case 11:
      return <CallBadge kind="kind" value={record.call_kind} />;
    case 12:
      return <CallBadge kind="result" value={record.result} />;
    case 13:
      return <Cell text={formatMissing(record.biz_code)} numeric />;
    case 14:
      return <Cell text={formatMissing(record.http_status)} numeric />;
    case 15:
      return <Cell text={formatDurationMs(record.duration_ms)} numeric />;
    case 16:
      // 命中权重是**原始权重值**（0~10000），不是占比。
      // 占比是"同智能体同环境下多条部署的聚合"（§13.4），本页只有一条记录，
      // 换算成百分比会得到一个没有意义的数。
      return <Cell text={formatMissing(record.hit_weight)} numeric />;
    case 17:
      // §7.1：错误信息"仅失败时显示"。
      return (
        <Cell
          text={record.result === "success" ? MISSING_VALUE : formatMissing(record.error_message)}
        />
      );
    case 18:
      return <Cell text={formatDateTime(record.started_at)} />;
    case 19:
      return <Cell text={formatDateTime(record.finished_at)} />;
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

/** 列设置（CV-09 / CV-09a）：默认可见列见 `components/calls/columns.ts`。 */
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
        {CALL_COLUMNS.map((column) => (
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

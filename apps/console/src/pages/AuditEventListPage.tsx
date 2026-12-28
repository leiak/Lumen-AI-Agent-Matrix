/**
 * V-08 审计日志页。
 *
 * 真源：`docs/platform/console-views.md` §10（列定义 / CV-26 / CV-26a / CV-26b）。
 *
 * ## 这一页是**只读**的
 *
 * 规则 CV-26：审计页**没有任何写操作入口**。敏感字段的脱敏由**后端在写入时**完成，
 * 前端**不做**二次脱敏——两套规则不一致时，"看起来已脱敏"反而不可信。
 *
 * ## 三条容易踩的坑
 *
 * 1. **CV-26a**：端点是**项目作用域**，只返回 `project_id = ctx.project_id` 的事件。
 *    租户级事件（`project_id = NULL`）**不在这里出现**——前端**不得**为它们
 *    单开一个筛选条件（那个端点不存在，混在一起会让"这个项目发生过什么"
 *    这个问题失去答案）。
 * 2. **CV-26b**：列表按 `created_at` **倒序**（最新在前），时间用**绝对时间**
 *    （审计页禁用相对时间）。
 * 3. **CV-06**：`0` 与"缺失"必须可区分；`detail` 是自由形状对象，
 *    按 JSON 折叠树渲染（CV-03）。
 */
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { useApiClient } from "../api/ApiContext";
import { type AuditEvent, type AuditEventListQuery, listAuditEvents } from "../api/audit";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { DateFilter, FilterBar, TextFilter, toUtcIso } from "../components/FilterBar";
import { IdCell } from "../components/IdCell";
import { JsonTree } from "../components/JsonTree";
import { Pagination } from "../components/Pagination";
import { formatDateTime, formatMissing, MISSING_VALUE } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

/** 筛选条件（本地时间串；发给服务端前统一换算成 UTC ISO）。 */
interface AuditFilters {
  action: string;
  actorId: string;
  resourceType: string;
  resourceId: string;
  rangeStart: string;
  rangeEnd: string;
}

const EMPTY_FILTERS: AuditFilters = {
  action: "",
  actorId: "",
  resourceType: "",
  resourceId: "",
  rangeStart: "",
  rangeEnd: "",
};

export function AuditEventListPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const { t } = useI18n();

  const [filters, setFilters] = useState<AuditFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const queryParams = useMemo<AuditEventListQuery>(() => {
    const params: AuditEventListQuery = { page, page_size: pageSize };
    if (filters.action.trim() !== "") {
      params.action = filters.action.trim();
    }
    if (filters.actorId.trim() !== "") {
      params.actor_id = filters.actorId.trim();
    }
    if (filters.resourceType.trim() !== "") {
      params.resource_type = filters.resourceType.trim();
    }
    if (filters.resourceId.trim() !== "") {
      params.resource_id = filters.resourceId.trim();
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
  }, [filters, page, pageSize]);

  const query = useQuery({
    queryKey: ["audit-events", projectId, queryParams],
    queryFn: ({ signal }) => listAuditEvents(client, projectId, queryParams, signal),
    // VS-21：刷新时保留旧数据，不清空。
    placeholderData: (previous) => previous,
  });

  const items = query.data?.items ?? [];
  // 显式列出键名：`Object.values` 对"没有索引签名的接口"会退化成 `any[]`，
  // 那样 `.trim()` 就成了对 `any` 的调用——类型检查形同虚设。
  const filtersActive = (Object.keys(filters) as (keyof AuditFilters)[]).some(
    (key) => filters[key].trim() !== "",
  );

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">{t("audit.title")}</h1>
        <p className="vs-page__subtitle">{t("audit.subtitle")}</p>
      </header>

      <FilterBar
        active={filtersActive}
        onReset={() => {
          setFilters(EMPTY_FILTERS);
          setPage(1);
        }}
      >
        <TextFilter
          id="audit-filter-action"
          label={t("audit.filter.action")}
          value={filters.action}
          onChange={(next) => {
            setFilters({ ...filters, action: next });
            setPage(1);
          }}
        />
        <TextFilter
          id="audit-filter-actor"
          label={t("audit.filter.actor")}
          value={filters.actorId}
          onChange={(next) => {
            setFilters({ ...filters, actorId: next });
            setPage(1);
          }}
        />
        <TextFilter
          id="audit-filter-resource-type"
          label={t("audit.filter.resource.type")}
          value={filters.resourceType}
          onChange={(next) => {
            setFilters({ ...filters, resourceType: next });
            setPage(1);
          }}
        />
        <TextFilter
          id="audit-filter-resource-id"
          label={t("audit.filter.resource.id")}
          value={filters.resourceId}
          onChange={(next) => {
            setFilters({ ...filters, resourceId: next });
            setPage(1);
          }}
        />
        <DateFilter
          id="audit-filter-range-start"
          label={t("audit.filter.range.start")}
          value={filters.rangeStart}
          onChange={(next) => {
            setFilters({ ...filters, rangeStart: next });
            setPage(1);
          }}
        />
        <DateFilter
          id="audit-filter-range-end"
          label={t("audit.filter.range.end")}
          value={filters.rangeEnd}
          onChange={(next) => {
            setFilters({ ...filters, rangeEnd: next });
            setPage(1);
          }}
        />
      </FilterBar>

      {query.isError ? (
        <ErrorState
          error={query.error}
          level="page"
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isPending ? <SkeletonRows rows={8} columns={8} /> : null}

      {query.isSuccess ? (
        items.length === 0 ? (
          <EmptyState
            variant={filtersActive ? "filtered" : "empty"}
            title={filtersActive ? t("audit.empty.filtered") : t("audit.empty.project")}
            description={
              filtersActive ? t("audit.empty.filtered.hint") : t("audit.empty.project.hint")
            }
          />
        ) : (
          <>
            <div className="vs-table-wrapper">
              <table className="vs-table">
                <caption className="visually-hidden">{t("audit.title")}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="vs-table__th">
                      {t("audit.column.id")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("audit.column.time")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("audit.column.actor")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("audit.column.actor.type")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("audit.column.action")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("audit.column.resource.type")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("audit.column.resource.id")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("audit.column.trace.id")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("audit.column.ip")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("audit.column.user.agent")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("audit.column.detail")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((event) => (
                    <tr key={event.id}>
                      <td className="vs-table__td">
                        <IdCell value={event.id} />
                      </td>
                      {/* 绝对时间：审计页禁用相对时间（CV-26b / §2.5）。 */}
                      <td className="vs-table__td">{formatDateTime(event.created_at)}</td>
                      <td className="vs-table__td">{formatMissing(event.actor_id)}</td>
                      <td className="vs-table__td">
                        <span
                          className={`vs-badge vs-badge--neutral vs-badge--actor-${event.actor_type}`}
                        >
                          {t.enum("audit.actor.type", event.actor_type)}
                        </span>
                      </td>
                      <td className="vs-table__td">
                        <code className="vs-code">{event.action}</code>
                      </td>
                      <td className="vs-table__td">{formatMissing(event.resource_type)}</td>
                      <td className="vs-table__td">
                        <IdCell value={event.resource_id} />
                      </td>
                      <td className="vs-table__td">
                        {event.trace_id === undefined || event.trace_id === "" ? (
                          <span className="vs-muted">{MISSING_VALUE}</span>
                        ) : (
                          <Link
                            className="vs-link"
                            to={`/projects/${projectId}/calls/${event.trace_id}`}
                          >
                            {event.trace_id}
                          </Link>
                        )}
                      </td>
                      <td className="vs-table__td">{formatMissing(event.ip)}</td>
                      <td className="vs-table__td">{formatMissing(event.user_agent)}</td>
                      <td className="vs-table__td">
                        <AuditDetail event={event} />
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
          </>
        )
      ) : null}
    </div>
  );
}

/**
 * 审计详情（`detail`）。
 *
 * 自由形状对象 → JSON 折叠树（CV-03）。**没有** `detail` 时显示 `—`，
 * 不渲染空白容器（§2.4）。
 */
function AuditDetail({ event }: { event: AuditEvent }): JSX.Element {
  const { t } = useI18n();
  if (event.detail === undefined) {
    return <span className="vs-muted">{MISSING_VALUE}</span>;
  }
  return (
    <details className="vs-trace-attributes__summary">
      <summary>{t("audit.detail.summary")}</summary>
      <JsonTree value={event.detail} />
    </details>
  );
}

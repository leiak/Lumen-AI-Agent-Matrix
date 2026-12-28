/**
 * V-07 告警中心。
 *
 * 真源：`docs/platform/console-views.md` §9.1（列定义）、
 * `docs/platform/alert-rules.md` §5（实例字段）/ §7（生命周期）。
 *
 * ## 唯一的写操作是「确认」
 *
 * `POST /v1/alerts/{alert_id}/ack`（权限点 `alert:ack`）。
 *
 * - **幂等**：对已 `acked` 的实例再确认返回原状态，且**不重复写审计**。
 * - **终态**：`resolved` 是终态，对其 ack 返回 `409`——
 *   所以**已恢复的行上不渲染「确认」按钮**（那是一个注定失败的请求）。
 *
 * ## CV-10：不乐观更新
 *
 * 点「确认」后页面**不**立刻把行改成 `acked`，而是等服务端确认成功再重新拉列表。
 * 告警是"坏消息"，乐观地把它标成已确认会让**漏掉真实故障**。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";

import {
  type Alert,
  type AlertListQuery,
  type AlertSeverity,
  type AlertStatus,
  ackAlert,
  listAlerts,
} from "../api/alerts";
import { useApiClient } from "../api/ApiContext";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { FilterBar, SelectFilter, TextFilter } from "../components/FilterBar";
import { IdCell } from "../components/IdCell";
import { Pagination } from "../components/Pagination";
import { formatDateTime, formatMissing, MISSING_VALUE } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

/** 告警状态闭集。 */
const STATUSES: readonly AlertStatus[] = ["firing", "resolved", "acked"];
/** 严重级别闭集。 */
const SEVERITIES: readonly AlertSeverity[] = ["info", "warning", "critical"];

interface AlertFilters {
  status: string;
  severity: string;
  targetId: string;
}

const EMPTY_FILTERS: AlertFilters = { status: "", severity: "", targetId: "" };

export function AlertListPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { t } = useI18n();

  const [filters, setFilters] = useState<AlertFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const queryParams = useMemo<AlertListQuery>(() => {
    const params: AlertListQuery = { page, page_size: pageSize };
    if (filters.status !== "") {
      params.status = filters.status as AlertStatus;
    }
    if (filters.severity !== "") {
      params.severity = filters.severity as AlertSeverity;
    }
    if (filters.targetId.trim() !== "") {
      params.target_id = filters.targetId.trim();
    }
    return params;
  }, [filters, page, pageSize]);

  const query = useQuery({
    queryKey: ["alerts", projectId, queryParams],
    queryFn: ({ signal }) => listAlerts(client, projectId, queryParams, signal),
    // VS-21：刷新时保留旧数据，不清空。
    placeholderData: (previous) => previous,
  });

  const mutation = useMutation({
    mutationFn: (alertId: string) => ackAlert(client, alertId),
    onSuccess: async () => {
      // CV-10：成功后重新拉列表，不做乐观更新。
      await queryClient.invalidateQueries({ queryKey: ["alerts", projectId] });
    },
  });

  const items = query.data?.items ?? [];
  const filtersActive =
    filters.status !== "" || filters.severity !== "" || filters.targetId.trim() !== "";

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">{t("alert.list.title")}</h1>
        <p className="vs-page__subtitle">{t("alert.list.subtitle")}</p>
      </header>

      <FilterBar
        active={filtersActive}
        onReset={() => {
          setFilters(EMPTY_FILTERS);
          setPage(1);
        }}
      >
        <SelectFilter
          id="alert-filter-status"
          label={t("alert.list.filter.status")}
          value={filters.status}
          options={STATUSES}
          enumNamespace="alert.status"
          onChange={(next) => {
            setFilters({ ...filters, status: next });
            setPage(1);
          }}
        />
        <SelectFilter
          id="alert-filter-severity"
          label={t("alert.list.filter.severity")}
          value={filters.severity}
          options={SEVERITIES}
          enumNamespace="alert.severity"
          onChange={(next) => {
            setFilters({ ...filters, severity: next });
            setPage(1);
          }}
        />
        <TextFilter
          id="alert-filter-target"
          label={t("alert.list.filter.target")}
          value={filters.targetId}
          onChange={(next) => {
            setFilters({ ...filters, targetId: next });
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

      {mutation.isError ? (
        <ErrorState
          error={mutation.error}
          level="block"
          onRetry={() => {
            mutation.reset();
          }}
        />
      ) : null}

      {query.isPending ? <SkeletonRows rows={8} columns={8} /> : null}

      {query.isSuccess ? (
        items.length === 0 ? (
          <EmptyState
            variant={filtersActive ? "filtered" : "empty"}
            title={filtersActive ? t("alert.list.empty.filtered") : t("alert.list.empty.project")}
            description={
              filtersActive
                ? t("alert.list.empty.filtered.hint")
                : t("alert.list.empty.project.hint")
            }
          />
        ) : (
          <>
            <div className="vs-table-wrapper">
              <table className="vs-table">
                <caption className="visually-hidden">{t("alert.list.title")}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="vs-table__th">
                      {t("alert.column.id")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.column.rule")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.column.target.type")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.column.target")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.column.severity")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.column.status")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.column.message")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.column.metric.value")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.column.started.at")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.column.resolved.at")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.column.ack.by")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.column.ack.at")}
                    </th>
                    <th scope="col" className="vs-table__th vs-table__th--actions">
                      {t("common.actions")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((alert) => (
                    <tr key={alert.id}>
                      <td className="vs-table__td">
                        <IdCell value={alert.id} />
                      </td>
                      <td className="vs-table__td">
                        <Link className="vs-link" to={`/projects/${projectId}/alert-rules`}>
                          {alert.rule_id}
                        </Link>
                      </td>
                      <td className="vs-table__td">
                        {alert.target_type === undefined ? (
                          <span className="vs-muted">{MISSING_VALUE}</span>
                        ) : (
                          t.enum("alert.target.type", alert.target_type)
                        )}
                      </td>
                      <td className="vs-table__td">
                        {alert.target_type === "agent" && alert.target_id !== undefined ? (
                          <Link
                            className="vs-link"
                            to={`/projects/${projectId}/agents/${alert.target_id}`}
                          >
                            {alert.target_id}
                          </Link>
                        ) : (
                          formatMissing(alert.target_id)
                        )}
                      </td>
                      <td className="vs-table__td">
                        <span className={`vs-badge vs-badge--alert-${alert.severity}`}>
                          {t.enum("alert.severity", alert.severity)}
                        </span>
                      </td>
                      <td className="vs-table__td">
                        <span className={`vs-badge vs-badge--alert-status-${alert.status}`}>
                          {t.enum("alert.status", alert.status)}
                        </span>
                      </td>
                      <td className="vs-table__td">{alert.message}</td>
                      <td className="vs-table__td vs-num">{formatMissing(alert.metric_value)}</td>
                      <td className="vs-table__td">{formatDateTime(alert.started_at)}</td>
                      <td className="vs-table__td">{formatDateTime(alert.resolved_at)}</td>
                      <td className="vs-table__td">{formatMissing(alert.ack_by)}</td>
                      <td className="vs-table__td">{formatDateTime(alert.ack_at)}</td>
                      <td className="vs-table__td vs-table__td--actions">
                        <AckButton
                          alert={alert}
                          busy={mutation.isPending}
                          onAck={mutation.mutate}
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
          </>
        )
      ) : null}
    </div>
  );
}

/**
 * 「确认」按钮。
 *
 * **只在 `firing` 上渲染**：
 * - `resolved` 是终态，ack 会返回 `409`（规则 CV-41 的同源约束）；
 * - `acked` 已经确认过了，再点一次是幂等的空操作——
 *   给它一个按钮只会让人以为"还没确认"。
 */
function AckButton({
  alert,
  busy,
  onAck,
}: {
  alert: Alert;
  busy: boolean;
  onAck: (alertId: string) => void;
}): JSX.Element {
  const { t } = useI18n();
  if (alert.status !== "firing") {
    return <span className="vs-muted">{MISSING_VALUE}</span>;
  }
  return (
    <button
      type="button"
      className="vs-button vs-button--ghost"
      disabled={busy}
      onClick={() => {
        onAck(alert.id);
      }}
    >
      {t("alert.action.ack")}
    </button>
  );
}

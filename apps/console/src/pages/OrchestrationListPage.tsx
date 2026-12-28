/**
 * V-09 编排定义列表。
 *
 * 真源：`docs/platform/console-views.md` §11.1（列定义）、
 * `docs/contracts/openapi.yaml` 的 `listOrchestrations` 与 `Orchestration` schema。
 *
 * ## 这一页是**只读**的
 *
 * 列表页只做两件事：列编排、看摘要。**写操作全在详情页**（校验 / 提交执行）——
 * 编排的写操作要么改定义（改 `name` / `version`，DSL 不可改，O-07），
 * 要么产生一次执行，都不是"点一行就完成"的事。
 *
 * ## 过滤在服务端
 *
 * 契约里列表端点只允许分页参数（`page` / `page_size`），所以本页**没有**筛选栏——
 * 加一个本地筛选就等于前端分页（VS-22）。
 *
 * ## 状态徽章用的是**期望态**
 *
 * `status` 是编排**自身**的期望态（`draft` / `active` / `disabled` / `archived`），
 * 与"执行态镜像"（`OrchestrationExecution.status`）是两回事——
 * 后者在详情页的执行记录里（CV-27）。
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";

import { useApiClient } from "../api/ApiContext";
import { dslCounts, listOrchestrations } from "../api/orchestrations";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { IdCell } from "../components/IdCell";
import { Pagination } from "../components/Pagination";
import { formatDateTime, formatMissing } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

export function OrchestrationListPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const { t } = useI18n();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const query = useQuery({
    queryKey: ["orchestrations", projectId, page, pageSize],
    queryFn: ({ signal }) =>
      listOrchestrations(client, projectId, { page, page_size: pageSize }, signal),
    // VS-21：刷新时保留旧数据，不清空。
    placeholderData: (previous) => previous,
  });

  const items = query.data?.items ?? [];

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">{t("orchestration.list.title")}</h1>
        <p className="vs-page__subtitle">{t("orchestration.list.subtitle")}</p>
      </header>

      {query.isError ? (
        <ErrorState
          error={query.error}
          level="page"
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isPending ? <SkeletonRows rows={6} columns={9} /> : null}

      {query.isSuccess ? (
        items.length === 0 ? (
          <EmptyState
            title={t("orchestration.list.empty.project")}
            description={t("orchestration.list.empty.project.hint")}
          />
        ) : (
          <>
            <div className="vs-table-wrapper">
              <table className="vs-table">
                <caption className="visually-hidden">{t("orchestration.list.title")}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="vs-table__th">
                      {t("orchestration.column.id")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("orchestration.column.name")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("orchestration.column.version")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("orchestration.column.status")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("orchestration.column.environment")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("orchestration.column.project")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("orchestration.column.dsl")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("orchestration.column.created.at")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("orchestration.column.updated.at")}
                    </th>
                    <th scope="col" className="vs-table__th vs-table__th--actions">
                      {t("common.actions")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((orchestration) => (
                    <tr key={orchestration.id}>
                      <td className="vs-table__td">
                        <IdCell value={orchestration.id} />
                      </td>
                      <td className="vs-table__td">{orchestration.name}</td>
                      <td className="vs-table__td">{orchestration.version}</td>
                      <td className="vs-table__td">
                        <span
                          className={`vs-badge vs-badge--orchestration-${orchestration.status}`}
                        >
                          {t.enum("orchestration.status", orchestration.status)}
                        </span>
                      </td>
                      <td className="vs-table__td">
                        {formatMissing(orchestration.environment_id)}
                      </td>
                      <td className="vs-table__td">{formatMissing(orchestration.project_id)}</td>
                      <td className="vs-table__td">
                        <DslSummary dsl={orchestration.dsl} />
                      </td>
                      <td className="vs-table__td">{formatDateTime(orchestration.created_at)}</td>
                      <td className="vs-table__td">{formatDateTime(orchestration.updated_at)}</td>
                      <td className="vs-table__td vs-table__td--actions">
                        <Link
                          className="vs-button vs-button--ghost"
                          to={`/projects/${projectId}/orchestrations/${orchestration.id}`}
                        >
                          {t("orchestration.action.detail")}
                        </Link>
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
 * DSL 摘要：节点数 / 边数。
 *
 * 只**计数**，不解释 DSL 的语义。缺 `nodes` / `edges` 时显示 `—`——
 * "没有节点"与"没告诉我有多少节点"是两件事（CV-06 / CV-08）。
 */
function DslSummary({ dsl }: { dsl: Parameters<typeof dslCounts>[0] }): JSX.Element {
  const { t } = useI18n();
  const counts = dslCounts(dsl);
  if (counts.nodes === undefined && counts.edges === undefined) {
    return <span className="vs-muted">—</span>;
  }
  return (
    <span className="vs-num">
      {t("orchestration.dsl.summary", {
        nodes: counts.nodes ?? "—",
        edges: counts.edges ?? "—",
      })}
    </span>
  );
}

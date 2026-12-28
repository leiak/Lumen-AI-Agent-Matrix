/**
 * V-07b 告警规则。
 *
 * 真源：`docs/platform/console-views.md` §9.2（列定义 / CV-24 / CV-25）、
 * `docs/platform/alert-rules.md` §2（字段规范）/ §4（指标对照表）。
 *
 * ## 三个写操作
 *
 * | 操作     | 端点                              | 权限点             |
 * | -------- | --------------------------------- | ------------------ |
 * | 新建     | `POST   /v1/projects/{pid}/alert-rules`      | `alert_rule:write`  |
 * | 更新     | `PATCH  /v1/projects/{pid}/alert-rules/{rid}` | `alert_rule:write`  |
 * | 删除     | `DELETE /v1/projects/{pid}/alert-rules/{rid}` | `alert_rule:delete` |
 *
 * 删除会**级联**删掉规则下的告警实例，所以要二次确认，并把级联数告诉用户。
 *
 * ## `expr` 只读（CV-24）
 *
 * 列表里展示 `expr`（排障时要能直接复制到 Prometheus 验证），
 * 但**没有**编辑入口——它是平台按 `metric` 预置的（R-06 / R-07）。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router-dom";

import {
  type AlertRule,
  type AlertRuleUpsert,
  createAlertRule,
  deleteAlertRule,
  listAlertRules,
  updateAlertRule,
} from "../api/alerts";
import { useApiClient } from "../api/ApiContext";
import { AlertRuleDialog } from "../components/alerts/AlertRuleDialog";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { IdCell } from "../components/IdCell";
import { Modal } from "../components/Modal";
import { Pagination } from "../components/Pagination";
import { formatDateTime, formatMissing, MISSING_VALUE } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

type DialogState =
  | { kind: "create" }
  | { kind: "edit"; rule: AlertRule }
  | { kind: "delete"; rule: AlertRule }
  | null;

export function AlertRuleListPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { t } = useI18n();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [dialog, setDialog] = useState<DialogState>(null);

  const query = useQuery({
    queryKey: ["alert-rules", projectId, page, pageSize],
    queryFn: ({ signal }) =>
      listAlertRules(client, projectId, { page, page_size: pageSize }, signal),
    // VS-21：刷新时保留旧数据，不清空。
    placeholderData: (previous) => previous,
  });

  const invalidate = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ["alert-rules", projectId] });
  };

  const createMutation = useMutation({
    mutationFn: (body: AlertRuleUpsert) => createAlertRule(client, projectId, body),
    onSuccess: invalidate,
  });

  const updateMutation = useMutation({
    mutationFn: (input: { rule: AlertRule; body: AlertRuleUpsert }) =>
      updateAlertRule(client, projectId, input.rule.id, input.body),
    onSuccess: invalidate,
  });

  const deleteMutation = useMutation({
    mutationFn: (ruleId: string) => deleteAlertRule(client, projectId, ruleId),
    onSuccess: invalidate,
  });

  const toggleMutation = useMutation({
    mutationFn: (rule: AlertRule) =>
      updateAlertRule(client, projectId, rule.id, { ...toUpsert(rule), enabled: !rule.enabled }),
    onSuccess: invalidate,
  });

  const mutationError =
    createMutation.error ?? updateMutation.error ?? deleteMutation.error ?? toggleMutation.error;

  const items = query.data?.items ?? [];
  const busy =
    createMutation.isPending ||
    updateMutation.isPending ||
    deleteMutation.isPending ||
    toggleMutation.isPending;

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">{t("alert.rule.title")}</h1>
        <p className="vs-page__subtitle">{t("alert.rule.subtitle")}</p>
      </header>

      <div className="vs-page__toolbar">
        <button
          type="button"
          className="vs-button vs-button--primary"
          onClick={() => {
            setDialog({ kind: "create" });
          }}
        >
          {t("alert.rule.action.create")}
        </button>
      </div>

      {query.isError ? (
        <ErrorState
          error={query.error}
          level="page"
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {mutationError !== null && mutationError !== undefined ? (
        <ErrorState
          error={mutationError}
          level="block"
          onRetry={() => {
            createMutation.reset();
            updateMutation.reset();
            deleteMutation.reset();
            toggleMutation.reset();
          }}
        />
      ) : null}

      {query.isPending ? <SkeletonRows rows={6} columns={6} /> : null}

      {query.isSuccess ? (
        items.length === 0 ? (
          <EmptyState
            title={t("alert.rule.empty.project")}
            description={t("alert.rule.empty.project.hint")}
          />
        ) : (
          <>
            <div className="vs-table-wrapper">
              <table className="vs-table">
                <caption className="visually-hidden">{t("alert.rule.title")}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="vs-table__th">
                      {t("alert.rule.column.id")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.rule.column.name")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.rule.column.target.type")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.rule.column.target")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.rule.column.metric")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.rule.column.operator")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.rule.column.threshold")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.rule.column.window.sec")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.rule.column.severity")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.rule.column.channels")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.rule.column.expr")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.rule.column.enabled")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("alert.rule.column.created.at")}
                    </th>
                    <th scope="col" className="vs-table__th vs-table__th--actions">
                      {t("common.actions")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((rule) => (
                    <tr key={rule.id}>
                      <td className="vs-table__td">
                        <IdCell value={rule.id} />
                      </td>
                      <td className="vs-table__td">{rule.name}</td>
                      <td className="vs-table__td">
                        {t.enum("alert.target.type", rule.target_type)}
                      </td>
                      <td className="vs-table__td">{formatMissing(rule.target_id)}</td>
                      <td className="vs-table__td">{t.enum("alert.metric", rule.metric)}</td>
                      <td className="vs-table__td">{t.enum("alert.operator", rule.operator)}</td>
                      <td className="vs-table__td vs-num">{rule.threshold}</td>
                      <td className="vs-table__td vs-num">{rule.window_sec}</td>
                      <td className="vs-table__td">
                        <span className={`vs-badge vs-badge--alert-${rule.severity}`}>
                          {t.enum("alert.severity", rule.severity)}
                        </span>
                      </td>
                      <td className="vs-table__td">
                        {rule.channels.length === 0 ? (
                          <span className="vs-muted">{MISSING_VALUE}</span>
                        ) : (
                          <span className="vs-tags">
                            {rule.channels.map((channel) => (
                              <span className="vs-tag" key={channel}>
                                {t.enum("alert.channel", channel)}
                              </span>
                            ))}
                          </span>
                        )}
                      </td>
                      <td className="vs-table__td">
                        {rule.expr === undefined ? (
                          <span className="vs-muted">{MISSING_VALUE}</span>
                        ) : (
                          <details className="vs-trace-attributes__summary">
                            <summary>{t("alert.rule.expr.summary")}</summary>
                            <code className="vs-code vs-code--wrap">{rule.expr}</code>
                          </details>
                        )}
                      </td>
                      <td className="vs-table__td">
                        <label className="vs-checkbox">
                          <input
                            type="checkbox"
                            checked={rule.enabled}
                            disabled={busy}
                            aria-label={`${t("alert.rule.column.enabled")}: ${rule.name}`}
                            onChange={() => {
                              toggleMutation.mutate(rule);
                            }}
                          />
                          {rule.enabled ? t("common.yes") : t("common.no")}
                        </label>
                      </td>
                      <td className="vs-table__td">{formatDateTime(rule.created_at)}</td>
                      <td className="vs-table__td vs-table__td--actions">
                        <div className="vs-row-actions">
                          <button
                            type="button"
                            className="vs-button vs-button--ghost"
                            disabled={busy}
                            onClick={() => {
                              setDialog({ kind: "edit", rule });
                            }}
                          >
                            {t("common.edit")}
                          </button>
                          <button
                            type="button"
                            className="vs-button vs-button--ghost vs-button--danger"
                            disabled={busy}
                            onClick={() => {
                              setDialog({ kind: "delete", rule });
                            }}
                          >
                            {t("common.delete")}
                          </button>
                        </div>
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

      {dialog !== null && dialog.kind !== "delete" ? (
        <AlertRuleDialog
          rule={dialog.kind === "edit" ? dialog.rule : undefined}
          busy={busy}
          onCancel={() => {
            setDialog(null);
          }}
          onSubmit={(body) => {
            setDialog(null);
            if (dialog.kind === "edit") {
              updateMutation.mutate({ rule: dialog.rule, body });
              return;
            }
            createMutation.mutate(body);
          }}
        />
      ) : null}

      {dialog !== null && dialog.kind === "delete" ? (
        <Modal
          title={t("alert.rule.action.delete.title")}
          onClose={() => {
            setDialog(null);
          }}
          footer={
            <>
              <button
                type="button"
                className="vs-button vs-button--secondary"
                onClick={() => {
                  setDialog(null);
                }}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="vs-button vs-button--danger"
                disabled={busy}
                onClick={() => {
                  const ruleId = dialog.rule.id;
                  setDialog(null);
                  deleteMutation.mutate(ruleId);
                }}
              >
                {t("common.confirm")}
              </button>
            </>
          }
        >
          <p>{t("alert.rule.action.delete.hint", { name: dialog.rule.name })}</p>
          <p className="vs-muted">{t("alert.rule.action.delete.cascade")}</p>
        </Modal>
      ) : null}
    </div>
  );
}

/**
 * 规则 → 写入体。
 *
 * 更新接口要求**全量**字段（`AlertRuleUpsert` 的必填集），
 * 所以"启用/停用"这类局部变更也必须把整条规则带回去。
 *
 * **不带 `expr`**：表达式由平台预置（CV-24 / R-07）。
 */
function toUpsert(rule: AlertRule): AlertRuleUpsert {
  return {
    name: rule.name,
    target_type: rule.target_type,
    ...(rule.target_id === undefined ? {} : { target_id: rule.target_id }),
    metric: rule.metric,
    operator: rule.operator,
    threshold: rule.threshold,
    window_sec: rule.window_sec,
    severity: rule.severity,
    channels: rule.channels,
    enabled: rule.enabled,
  };
}

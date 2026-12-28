/**
 * V-09b 编排详情与执行。
 *
 * 真源：`docs/platform/console-views.md` §11.2（详情 / 校验 / 提交 / 执行列表）、
 * `docs/contracts/openapi.yaml` 的 `getOrchestration` / `validateOrchestration` /
 * `runOrchestration` / `listOrchestrationExecutions`，
 * `docs/contracts/orchestration.md` §7（执行态镜像）/ §8.1（校验）/ §8.2（提交）。
 *
 * ## 三条贯穿全页的规则
 *
 * ① **CV-27：平台不是执行引擎**。`data.status` 是 **Temporal 执行态的镜像**，
 *    不是平台自己的状态机。所以本页**没有**「重试执行」按钮——重试由 Temporal 侧
 *    或上游触发，平台不暴露 Temporal 的内部操作 API。
 *    执行态也**不得**被当成权威的「期望」展示，所以执行状态用的是**另一套**徽章，
 *    与编排自身的期望态（`draft` / `active` …）在视觉上分开。
 * ② **CV-28：`node_states[]` 必须容错渲染**。缺 `node_id` 的节点显示「未知节点」，
 *    缺时间的节点按缺失呈现，**绝不能**因为一条异常就丢掉整个数组。
 * ③ **CV-10：不乐观更新**。提交执行后页面**不**立刻插一行执行记录，
 *    而是等服务端确认成功再重新拉列表——202 只代表「已提交」，
 *    此刻那条执行记录可能还没落库。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";

import { useApiClient } from "../api/ApiContext";
import {
  type OrchestrationExecution,
  type OrchestrationNodeState,
  type OrchestrationValidation,
  getOrchestration,
  listOrchestrationExecutions,
  runOrchestration,
  validateOrchestration,
} from "../api/orchestrations";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { FieldRow } from "../components/FieldRow";
import { IdCell } from "../components/IdCell";
import { JsonTree } from "../components/JsonTree";
import { Pagination } from "../components/Pagination";
import { formatDateTime, formatMissing, MISSING_VALUE } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

export function OrchestrationDetailPage(): JSX.Element {
  const { projectId = "", orchestrationId = "" } = useParams<{
    projectId: string;
    orchestrationId: string;
  }>();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { t } = useI18n();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [idempotencyKey, setIdempotencyKey] = useState("");

  const detail = useQuery({
    queryKey: ["orchestration", projectId, orchestrationId],
    queryFn: ({ signal }) => getOrchestration(client, projectId, orchestrationId, signal),
    // VS-21：刷新时保留旧数据，不清空。
    placeholderData: (previous) => previous,
  });

  const executions = useQuery({
    queryKey: ["orchestration", "executions", projectId, orchestrationId, page, pageSize],
    queryFn: ({ signal }) =>
      listOrchestrationExecutions(
        client,
        projectId,
        orchestrationId,
        { page, page_size: pageSize },
        signal,
      ),
    placeholderData: (previous) => previous,
  });

  const validateMutation = useMutation({
    mutationFn: () => validateOrchestration(client, projectId, orchestrationId),
  });

  const runMutation = useMutation({
    mutationFn: () =>
      runOrchestration(
        client,
        projectId,
        orchestrationId,
        idempotencyKey.trim() === "" ? {} : { idempotency_key: idempotencyKey.trim() },
      ),
    onSuccess: async () => {
      // CV-10：等服务端确认后再重新拉执行记录，不做乐观插入。
      await queryClient.invalidateQueries({
        queryKey: ["orchestration", "executions", projectId, orchestrationId],
      });
    },
  });

  const orchestration = detail.data;
  const items = executions.data?.items ?? [];

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">
          {orchestration?.name !== undefined && orchestration.name !== ""
            ? orchestration.name
            : t("orchestration.detail.title")}
        </h1>
        <p className="vs-page__subtitle">{t("orchestration.detail.subtitle")}</p>
      </header>

      {detail.isError ? (
        <ErrorState
          error={detail.error}
          level="page"
          onRetry={() => {
            void detail.refetch();
          }}
        />
      ) : null}

      {detail.isPending ? <SkeletonRows rows={3} columns={4} /> : null}

      {orchestration !== undefined ? (
        <>
          <section className="vs-card">
            <h2 className="vs-card__title">{t("orchestration.detail.info.title")}</h2>
            <div className="vs-field-grid">
              <FieldRow label={t("orchestration.column.id")}>
                <IdCell value={orchestration.id} />
              </FieldRow>
              <FieldRow label={t("orchestration.column.name")}>{orchestration.name}</FieldRow>
              <FieldRow label={t("orchestration.column.version")}>{orchestration.version}</FieldRow>
              <FieldRow label={t("orchestration.column.status")}>
                <span className={`vs-badge vs-badge--orchestration-${orchestration.status}`}>
                  {t.enum("orchestration.status", orchestration.status)}
                </span>
              </FieldRow>
              <FieldRow label={t("orchestration.column.environment")}>
                {formatMissing(orchestration.environment_id)}
              </FieldRow>
              <FieldRow label={t("orchestration.column.project")}>
                {formatMissing(orchestration.project_id)}
              </FieldRow>
              <FieldRow label={t("orchestration.column.created.at")}>
                {formatDateTime(orchestration.created_at)}
              </FieldRow>
              <FieldRow label={t("orchestration.column.updated.at")}>
                {formatDateTime(orchestration.updated_at)}
              </FieldRow>
            </div>
          </section>

          <section className="vs-card">
            <h2 className="vs-card__title">{t("orchestration.detail.dsl.title")}</h2>
            <p className="vs-card__description">{t("orchestration.detail.dsl.hint")}</p>
            {orchestration.dsl === undefined ? (
              <span className="vs-muted">{MISSING_VALUE}</span>
            ) : (
              <details className="vs-card__schema">
                <summary>{t("orchestration.detail.dsl.summary")}</summary>
                <JsonTree value={orchestration.dsl} />
              </details>
            )}
          </section>

          <section className="vs-card">
            <h2 className="vs-card__title">{t("orchestration.detail.actions.title")}</h2>
            <p className="vs-card__description">{t("orchestration.detail.actions.hint")}</p>

            <div className="vs-page__toolbar">
              <button
                type="button"
                className="vs-button vs-button--secondary"
                disabled={validateMutation.isPending}
                onClick={() => {
                  validateMutation.mutate();
                }}
              >
                {t("orchestration.action.validate")}
              </button>
              <button
                type="button"
                className="vs-button vs-button--primary"
                disabled={runMutation.isPending}
                onClick={() => {
                  runMutation.mutate();
                }}
              >
                {t("orchestration.action.run")}
              </button>
              <label className="vs-orchestration__idempotency">
                <span className="vs-field-row__label">
                  {t("orchestration.field.idempotency.key")}
                </span>
                <input
                  className="vs-input"
                  type="text"
                  value={idempotencyKey}
                  placeholder={t("orchestration.field.idempotency.key.placeholder")}
                  onChange={(event) => {
                    setIdempotencyKey(event.target.value);
                  }}
                />
              </label>
            </div>
            <p className="vs-muted vs-orchestration__idempotency-hint">
              {t("orchestration.field.idempotency.key.hint")}
            </p>

            {validateMutation.isError ? (
              <ErrorState
                error={validateMutation.error}
                level="block"
                onRetry={() => {
                  validateMutation.reset();
                }}
              />
            ) : null}
            {validateMutation.isSuccess ? (
              <ValidationResult result={validateMutation.data} />
            ) : null}

            {runMutation.isError ? (
              <ErrorState
                error={runMutation.error}
                level="block"
                onRetry={() => {
                  runMutation.reset();
                }}
              />
            ) : null}
            {runMutation.isSuccess ? (
              <div className="vs-orchestration__run-result">
                <p className="vs-orchestration__run-hint">{t("orchestration.run.accepted")}</p>
                <div className="vs-field-grid">
                  <FieldRow label={t("orchestration.run.workflow.id")}>
                    <code className="vs-code vs-code--wrap">{runMutation.data.workflow_id}</code>
                  </FieldRow>
                  <FieldRow label={t("orchestration.run.run.id")}>
                    <code className="vs-code vs-code--wrap">{runMutation.data.run_id}</code>
                  </FieldRow>
                  <FieldRow label={t("orchestration.run.execution.id")}>
                    <code className="vs-code vs-code--wrap">{runMutation.data.execution_id}</code>
                  </FieldRow>
                </div>
              </div>
            ) : null}
          </section>
        </>
      ) : null}

      <section className="vs-card">
        <div className="vs-card__header">
          <h2 className="vs-card__title">{t("orchestration.execution.title")}</h2>
        </div>
        <p className="vs-card__description">{t("orchestration.execution.hint")}</p>

        {executions.isError ? (
          <ErrorState
            error={executions.error}
            level="block"
            onRetry={() => {
              void executions.refetch();
            }}
          />
        ) : null}

        {executions.isPending ? <SkeletonRows rows={5} columns={12} /> : null}

        {executions.isSuccess ? (
          items.length === 0 ? (
            <EmptyState
              title={t("orchestration.execution.empty")}
              description={t("orchestration.execution.empty.hint")}
            />
          ) : (
            <>
              <div className="vs-table-wrapper">
                <table className="vs-table">
                  <caption className="visually-hidden">
                    {t("orchestration.execution.title")}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col" className="vs-table__th">
                        {t("orchestration.execution.column.id")}
                      </th>
                      <th scope="col" className="vs-table__th">
                        {t("orchestration.execution.column.orchestration")}
                      </th>
                      <th scope="col" className="vs-table__th">
                        {t("orchestration.execution.column.temporal.run.id")}
                      </th>
                      <th scope="col" className="vs-table__th">
                        {t("orchestration.execution.column.status")}
                      </th>
                      <th scope="col" className="vs-table__th">
                        {t("orchestration.execution.column.trace.id")}
                      </th>
                      <th scope="col" className="vs-table__th">
                        {t("orchestration.execution.column.inputs")}
                      </th>
                      <th scope="col" className="vs-table__th">
                        {t("orchestration.execution.column.outputs")}
                      </th>
                      <th scope="col" className="vs-table__th">
                        {t("orchestration.execution.column.error.code")}
                      </th>
                      <th scope="col" className="vs-table__th">
                        {t("orchestration.execution.column.error.message")}
                      </th>
                      <th scope="col" className="vs-table__th">
                        {t("orchestration.execution.column.node.states")}
                      </th>
                      <th scope="col" className="vs-table__th">
                        {t("orchestration.execution.column.started.at")}
                      </th>
                      <th scope="col" className="vs-table__th">
                        {t("orchestration.execution.column.finished.at")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((execution) => (
                      <ExecutionRow
                        key={execution.id}
                        execution={execution}
                        projectId={projectId}
                      />
                    ))}
                  </tbody>
                </table>
              </div>

              <Pagination
                page={executions.data?.page ?? page}
                pageSize={executions.data?.page_size ?? pageSize}
                total={executions.data?.total ?? 0}
                hasNext={executions.data?.has_next ?? false}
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
      </section>
    </div>
  );
}

/**
 * 校验结果。
 *
 * 校验**不通过**时**逐条**列出错误（规则 / 节点 / 说明）——
 * 把三条错误合并成一句话会让人无法定位是哪一条出的问题（CV-41 的同源约束）。
 */
function ValidationResult({ result }: { result: OrchestrationValidation }): JSX.Element {
  const { t } = useI18n();
  const errors = result.errors ?? [];

  if (result.valid) {
    return (
      <p className="vs-orchestration__validation vs-orchestration__validation--ok" role="status">
        {t("orchestration.validation.valid")}
      </p>
    );
  }

  return (
    <div
      className="vs-orchestration__validation vs-orchestration__validation--failed"
      role="status"
    >
      <p className="vs-orchestration__validation-title">{t("orchestration.validation.invalid")}</p>
      {errors.length === 0 ? (
        <p className="vs-muted">{t("orchestration.validation.no.detail")}</p>
      ) : (
        <ul className="vs-orchestration__validation-list">
          {errors.map((error, index) => (
            <li key={`${error.rule_id ?? ""}-${error.node_id ?? ""}-${index}`}>
              <span className="vs-code">{error.rule_id ?? MISSING_VALUE}</span>
              <span className="vs-code">{error.node_id ?? MISSING_VALUE}</span>
              <span>{error.message}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * 一条执行记录。
 *
 * 执行态**只读**——CV-27 明确不提供「重试执行」按钮，所以这一行没有任何写操作。
 */
function ExecutionRow({
  execution,
  projectId,
}: {
  execution: OrchestrationExecution;
  projectId: string;
}): JSX.Element {
  const { t } = useI18n();

  return (
    <tr>
      <td className="vs-table__td">
        <IdCell value={execution.id} />
      </td>
      <td className="vs-table__td">
        <Link
          className="vs-link"
          to={`/projects/${projectId}/orchestrations/${execution.orchestration_id}`}
        >
          {execution.orchestration_id}
        </Link>
      </td>
      <td className="vs-table__td">
        <IdCell value={execution.temporal_run_id} />
      </td>
      <td className="vs-table__td">
        <span className={`vs-badge vs-badge--orchestration-execution-${execution.status}`}>
          {t.enum("orchestration.execution.status", execution.status)}
        </span>
      </td>
      <td className="vs-table__td">
        {execution.trace_id === undefined ? (
          <span className="vs-muted">{MISSING_VALUE}</span>
        ) : (
          <Link className="vs-link" to={`/projects/${projectId}/calls/${execution.trace_id}`}>
            {execution.trace_id}
          </Link>
        )}
      </td>
      <td className="vs-table__td">
        <JsonDisclosure
          value={execution.inputs}
          label={t("orchestration.execution.inputs.label")}
        />
      </td>
      <td className="vs-table__td">
        <JsonDisclosure
          value={execution.outputs}
          label={t("orchestration.execution.outputs.label")}
        />
      </td>
      <td className="vs-table__td vs-num">{formatMissing(execution.error_code)}</td>
      <td className="vs-table__td">{formatMissing(execution.error_message)}</td>
      <td className="vs-table__td">
        <NodeStates states={execution.node_states} />
      </td>
      <td className="vs-table__td">{formatDateTime(execution.started_at)}</td>
      <td className="vs-table__td">{formatDateTime(execution.finished_at)}</td>
    </tr>
  );
}

/**
 * 自由形状 JSON 的折叠块（输入 / 输出）。
 *
 * 表格单元格里放完整 JSON 会把表格撑爆，所以默认折叠；
 * 空对象显示「空对象」而不是 `—`——空容器是**有**这个值（CV-06）。
 */
function JsonDisclosure({
  value,
  label,
}: {
  value: Readonly<Record<string, unknown>> | undefined;
  label: string;
}): JSX.Element {
  const { t } = useI18n();
  if (value === undefined) {
    return <span className="vs-muted">{MISSING_VALUE}</span>;
  }
  if (Object.keys(value).length === 0) {
    return <span className="vs-muted">{t("common.json.empty")}</span>;
  }
  return (
    <details className="vs-trace-attributes__summary">
      <summary>{label}</summary>
      <JsonTree value={value} />
    </details>
  );
}

/**
 * 节点状态时间线（CV-28）。
 *
 * **逐条兜底**：
 * - 缺 `node_id` → 「未知节点」；
 * - 缺状态 → 按缺失呈现（徽章给原始值或 `—`）；
 * - 缺时间 → `—`（不参与时序排布，但**不隐藏**该节点）。
 *
 * **绝不**因为某一条异常就把整个数组丢掉。
 */
function NodeStates({
  states,
}: {
  states: readonly OrchestrationNodeState[] | undefined;
}): JSX.Element {
  const { t } = useI18n();
  if (states === undefined) {
    return <span className="vs-muted">{MISSING_VALUE}</span>;
  }
  if (states.length === 0) {
    return <span className="vs-muted">{t("orchestration.execution.node.states.empty")}</span>;
  }
  return (
    <details className="vs-trace-attributes__summary">
      <summary>
        {t("orchestration.execution.node.states.summary", { count: states.length })}
      </summary>
      <ul className="vs-orchestration__node-states">
        {states.map((state, index) => (
          <li key={`${state.node_id ?? "unknown"}-${index}`}>
            <span className="vs-code">{state.node_id ?? t("orchestration.node.unknown")}</span>
            <span className={`vs-badge vs-badge--orchestration-node-${state.status ?? "unknown"}`}>
              {state.status === undefined
                ? MISSING_VALUE
                : t.enum("orchestration.node.status", state.status)}
            </span>
            <span className="vs-muted">{formatDateTime(state.started_at)}</span>
            <span className="vs-muted">{formatDateTime(state.finished_at)}</span>
            <span className="vs-num">{formatMissing(state.error_code)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

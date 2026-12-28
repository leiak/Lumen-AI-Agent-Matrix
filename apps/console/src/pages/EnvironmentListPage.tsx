/**
 * V-11b 环境设置。
 *
 * 真源：`docs/platform/console-views.md` §12.5（V-11b 环境设置）、
 * `docs/contracts/openapi.yaml` 的 `Environment` / `EnvironmentCreate` 与
 * `listEnvironments` / `createEnvironment` / `updateEnvironment` /
 * `deleteEnvironment`。
 *
 * ## 环境 ID 与环境名**都要看得见**（规则 CV-38）
 *
 * Manifest 用的是**环境名**（C-07），调用与部署用**环境 id**
 * （`env_` + 26 位 ULID）。两个都得在列表里能对上，否则用户不知道
 * Manifest 里该填哪一个。
 *
 * ## 创建与更新的请求体**不一样**
 *
 * - `createEnvironment` 只收 `name` / `display_name` / `is_default`
 *   （契约 `EnvironmentCreate`，`additionalProperties: false`）；
 * - `updateEnvironment` 只收 `display_name` / `config`——**没有** `name`
 *   （环境名是 Manifest 里用的标识，改了会让既有部署对不上），
 *   也**没有** `is_default`（契约里更新体不含这个键）。
 *
 * 因此控制台**不提供**"把已有环境设为默认 / 取消默认"的按钮——契约里
 * 没有这个动作，前端自造一个就等于凭空造语义（CV-01）。
 *
 * ## 删除是**物理删除**
 *
 * 仍有部署 / 调用记录 / 编排引用它时，服务端返回 `20012`（HTTP 409）并说明
 * **被什么挡住**。控制台原样展示服务端的消息，**不**在前端复刻引用关系
 * （CV-01）。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router-dom";

import { useApiClient } from "../api/ApiContext";
import {
  type Environment,
  type EnvironmentCreate,
  type EnvironmentUpdate,
  createEnvironment,
  deleteEnvironment,
  listEnvironments,
  updateEnvironment,
} from "../api/environments";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { IdCell } from "../components/IdCell";
import { JsonTree } from "../components/JsonTree";
import { Modal } from "../components/Modal";
import { formatDateTime, formatMissing, MISSING_VALUE } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

type DialogState =
  | { kind: "create" }
  | { kind: "edit"; environment: Environment }
  | { kind: "delete"; environment: Environment }
  | null;

export function EnvironmentListPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { t } = useI18n();

  const [dialog, setDialog] = useState<DialogState>(null);

  const query = useQuery({
    queryKey: ["environments", projectId],
    queryFn: ({ signal }) => listEnvironments(client, projectId, signal),
    // VS-21：刷新时保留旧数据，不清空。
    placeholderData: (previous) => previous,
  });

  const invalidate = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ["environments", projectId] });
  };

  const createMutation = useMutation({
    mutationFn: (body: EnvironmentCreate) => createEnvironment(client, projectId, body),
    onSuccess: invalidate,
  });

  const updateMutation = useMutation({
    mutationFn: (input: { environment: Environment; body: EnvironmentUpdate }) =>
      updateEnvironment(client, projectId, input.environment.id, input.body),
    onSuccess: invalidate,
  });

  const deleteMutation = useMutation({
    mutationFn: (environmentId: string) => deleteEnvironment(client, projectId, environmentId),
    onSuccess: invalidate,
  });

  const mutationError = createMutation.error ?? updateMutation.error ?? deleteMutation.error;
  const busy = createMutation.isPending || updateMutation.isPending || deleteMutation.isPending;

  const items = query.data ?? [];

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">{t("environment.title")}</h1>
        <p className="vs-page__subtitle">{t("environment.subtitle")}</p>
      </header>

      <div className="vs-page__toolbar">
        <button
          type="button"
          className="vs-button vs-button--primary"
          onClick={() => {
            setDialog({ kind: "create" });
          }}
        >
          {t("environment.action.create")}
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
          }}
        />
      ) : null}

      {query.isPending ? <SkeletonRows rows={5} columns={7} /> : null}

      {query.isSuccess ? (
        items.length === 0 ? (
          <EmptyState title={t("environment.empty")} description={t("environment.empty.hint")} />
        ) : (
          <div className="vs-table-wrapper">
            <table className="vs-table">
              <caption className="visually-hidden">{t("environment.title")}</caption>
              <thead>
                <tr>
                  <th scope="col" className="vs-table__th">
                    {t("environment.column.id")}
                  </th>
                  <th scope="col" className="vs-table__th">
                    {t("environment.column.project")}
                  </th>
                  <th scope="col" className="vs-table__th">
                    {t("environment.column.name")}
                  </th>
                  <th scope="col" className="vs-table__th">
                    {t("environment.column.display.name")}
                  </th>
                  <th scope="col" className="vs-table__th">
                    {t("environment.column.is.default")}
                  </th>
                  <th scope="col" className="vs-table__th">
                    {t("environment.column.config")}
                  </th>
                  <th scope="col" className="vs-table__th">
                    {t("environment.column.created.at")}
                  </th>
                  <th scope="col" className="vs-table__th">
                    {t("environment.column.updated.at")}
                  </th>
                  <th scope="col" className="vs-table__th vs-table__th--actions">
                    {t("common.actions")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((environment) => (
                  <tr key={environment.id}>
                    <td className="vs-table__td">
                      <IdCell value={environment.id} />
                    </td>
                    <td className="vs-table__td">{formatMissing(environment.project_id)}</td>
                    <td className="vs-table__td">
                      <code className="vs-code--inline">{environment.name}</code>
                    </td>
                    <td className="vs-table__td">{formatMissing(environment.display_name)}</td>
                    <td className="vs-table__td">
                      {environment.is_default ? t("common.yes") : t("common.no")}
                    </td>
                    <td className="vs-table__td">
                      <EnvironmentConfigCell config={environment.config} />
                    </td>
                    <td className="vs-table__td">{formatDateTime(environment.created_at)}</td>
                    <td className="vs-table__td">{formatDateTime(environment.updated_at)}</td>
                    <td className="vs-table__td vs-table__td--actions">
                      <div className="vs-row-actions">
                        <button
                          type="button"
                          className="vs-button vs-button--ghost"
                          disabled={busy}
                          onClick={() => {
                            setDialog({ kind: "edit", environment });
                          }}
                        >
                          {t("common.edit")}
                        </button>
                        <button
                          type="button"
                          className="vs-button vs-button--ghost vs-button--danger"
                          disabled={busy}
                          onClick={() => {
                            setDialog({ kind: "delete", environment });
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
        )
      ) : null}

      {dialog !== null && dialog.kind === "create" ? (
        <EnvironmentCreateDialog
          busy={busy}
          onCancel={() => {
            setDialog(null);
          }}
          onSubmit={(body) => {
            setDialog(null);
            createMutation.mutate(body);
          }}
        />
      ) : null}

      {dialog !== null && dialog.kind === "edit" ? (
        <EnvironmentEditDialog
          environment={dialog.environment}
          busy={busy}
          onCancel={() => {
            setDialog(null);
          }}
          onSubmit={(body) => {
            setDialog(null);
            updateMutation.mutate({ environment: dialog.environment, body });
          }}
        />
      ) : null}

      {dialog !== null && dialog.kind === "delete" ? (
        <Modal
          title={t("environment.delete.title")}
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
                  const environmentId = dialog.environment.id;
                  setDialog(null);
                  deleteMutation.mutate(environmentId);
                }}
              >
                {t("common.confirm")}
              </button>
            </>
          }
        >
          <p>{t("environment.delete.hint", { name: dialog.environment.name })}</p>
          <p className="vs-muted">{t("environment.delete.confirm.hint")}</p>
        </Modal>
      ) : null}
    </div>
  );
}

/**
 * 环境配置单元格。
 *
 * `config` 是**自由形状**对象（契约 `type: object`，无 `properties`）——
 * 键由数据决定，所以默认折叠、点开看结构（CV-03 / CV-08）。
 * 缺失与空对象是两件事：缺失 → `—`，空对象 → `{}`。
 */
function EnvironmentConfigCell({ config }: { config?: Record<string, unknown> }): JSX.Element {
  const { t } = useI18n();
  if (config === undefined) {
    return <span className="vs-muted">{MISSING_VALUE}</span>;
  }
  if (Object.keys(config).length === 0) {
    return <span className="vs-code">{"{}"}</span>;
  }
  return (
    <details className="vs-trace-attributes__summary">
      <summary>{t("environment.config.summary")}</summary>
      <JsonTree value={config} emptyLabel={t("common.json.empty")} />
    </details>
  );
}

/** 创建环境。 */
function EnvironmentCreateDialog({
  busy,
  onCancel,
  onSubmit,
}: {
  busy: boolean;
  onCancel: () => void;
  onSubmit: (body: EnvironmentCreate) => void;
}): JSX.Element {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = (): void => {
    if (name.trim() === "") {
      setError(t("environment.form.name.required"));
      return;
    }
    setError(null);
    onSubmit({
      name,
      ...(displayName === "" ? {} : { display_name: displayName }),
      is_default: isDefault,
    });
  };

  return (
    <Modal
      title={t("environment.form.create.title")}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="vs-button vs-button--secondary" onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="vs-button vs-button--primary"
            disabled={busy}
            onClick={() => {
              submit();
            }}
          >
            {t("common.confirm")}
          </button>
        </>
      }
    >
      <p className="vs-muted">{t("environment.form.name.hint")}</p>
      <div className="vs-field">
        <label className="vs-field__label" htmlFor="environment-create-name">
          {t("environment.form.name")}
        </label>
        <input
          id="environment-create-name"
          className="vs-input"
          type="text"
          value={name}
          disabled={busy}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </div>
      <div className="vs-field">
        <label className="vs-field__label" htmlFor="environment-create-display-name">
          {t("environment.form.display.name")}
        </label>
        <input
          id="environment-create-display-name"
          className="vs-input"
          type="text"
          value={displayName}
          disabled={busy}
          onChange={(event) => {
            setDisplayName(event.target.value);
          }}
        />
      </div>
      <label className="vs-checkbox">
        <input
          type="checkbox"
          checked={isDefault}
          disabled={busy}
          onChange={(event) => {
            setIsDefault(event.target.checked);
          }}
        />
        {t("environment.form.is.default")}
      </label>
      {error !== null ? (
        <p className="vs-field__error" role="alert">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}

/**
 * 编辑环境。
 *
 * 只有 `display_name` 与 `config` 两个键——**没有** `name`、**没有**
 * `is_default`（契约的更新体不含它们）。
 */
function EnvironmentEditDialog({
  environment,
  busy,
  onCancel,
  onSubmit,
}: {
  environment: Environment;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (body: EnvironmentUpdate) => void;
}): JSX.Element {
  const { t } = useI18n();
  const [displayName, setDisplayName] = useState(environment.display_name ?? "");
  const [configText, setConfigText] = useState(JSON.stringify(environment.config ?? {}, null, 2));
  const [configError, setConfigError] = useState<string | null>(null);

  const submit = (): void => {
    let config: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(configText);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        setConfigError(t("environment.form.config.invalid"));
        return;
      }
      config = parsed as Record<string, unknown>;
    } catch {
      setConfigError(t("environment.form.config.invalid"));
      return;
    }
    setConfigError(null);
    onSubmit({
      ...(displayName === "" ? {} : { display_name: displayName }),
      config,
    });
  };

  return (
    <Modal
      title={t("environment.form.edit.title")}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="vs-button vs-button--secondary" onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="vs-button vs-button--primary"
            disabled={busy}
            onClick={() => {
              submit();
            }}
          >
            {t("common.confirm")}
          </button>
        </>
      }
    >
      <div className="vs-field">
        <label className="vs-field__label" htmlFor="environment-edit-display-name">
          {t("environment.form.display.name")}
        </label>
        <input
          id="environment-edit-display-name"
          className="vs-input"
          type="text"
          value={displayName}
          disabled={busy}
          onChange={(event) => {
            setDisplayName(event.target.value);
          }}
        />
      </div>
      <div className="vs-field">
        <label className="vs-field__label" htmlFor="environment-edit-config">
          {t("environment.form.config")}
        </label>
        <textarea
          id="environment-edit-config"
          className="vs-input vs-input--textarea"
          rows={6}
          value={configText}
          disabled={busy}
          onChange={(event) => {
            setConfigText(event.target.value);
          }}
        />
      </div>
      {configError !== null ? (
        <p className="vs-field__error" role="alert">
          {configError}
        </p>
      ) : null}
    </Modal>
  );
}

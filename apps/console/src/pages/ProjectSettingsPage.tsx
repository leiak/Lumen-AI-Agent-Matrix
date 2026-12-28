/**
 * V-11 项目设置。
 *
 * 真源：`docs/platform/console-views.md` §12.5（V-11 项目设置）、
 * `docs/contracts/openapi.yaml` 的 `Project` / `ProjectUpdate` 与
 * `getProject` / `updateProject`。
 *
 * ## 三个字段可改，其余只读
 *
 * `ProjectUpdate` 的 `additionalProperties: false`——只允许
 * `display_name` / `description` / `settings`。`name`（内部名）、`owner_id`
 * （OIDC `sub`）与 `status` **不可改**，页面只读展示并说明原因。
 *
 * ## `settings` 是自由形状的
 *
 * 契约里 `settings` 是 `type: object`（没有 `properties`），键由数据决定。
 * 控制台给一个 JSON 编辑器，**不解析语义**（CV-01 / CV-08）——
 * JSON 不合法时在本地拦下并说明，**不发请求**。
 *
 * ## CV-10：不乐观更新
 *
 * 保存成功后**重新拉**项目详情，而不是把输入框里的值直接当成"已生效"。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router-dom";

import { useApiClient } from "../api/ApiContext";
import { type Project, type ProjectUpdate, getProject, updateProject } from "../api/projects";
import { ErrorState, SkeletonRows } from "../components/Feedback";
import { FieldRow } from "../components/FieldRow";
import { IdCell } from "../components/IdCell";
import { formatDateTime, formatMissing } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

export function ProjectSettingsPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { t } = useI18n();

  const project = useQuery({
    queryKey: ["project", projectId],
    queryFn: ({ signal }) => getProject(client, projectId, signal),
    // VS-21：刷新时保留旧数据，不清空。
    placeholderData: (previous) => previous,
  });

  const saveMutation = useMutation({
    mutationFn: (body: ProjectUpdate) => updateProject(client, projectId, body),
    onSuccess: async () => {
      // CV-10：等服务端确认后再重新拉详情，不做乐观更新。
      await queryClient.invalidateQueries({ queryKey: ["project", projectId] });
    },
  });

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">{t("project.settings.title")}</h1>
        <p className="vs-page__subtitle">{t("project.settings.subtitle")}</p>
      </header>

      {project.isError ? (
        <ErrorState
          error={project.error}
          level="page"
          onRetry={() => {
            void project.refetch();
          }}
        />
      ) : null}

      {project.isPending ? <SkeletonRows rows={4} columns={3} /> : null}

      {project.isSuccess ? (
        <>
          <section className="vs-card">
            <h2 className="vs-card__title">{t("project.settings.info.title")}</h2>
            <p className="vs-card__description">{t("project.settings.readonly.hint")}</p>
            <div className="vs-field-grid">
              <FieldRow label={t("project.settings.field.id")}>
                <IdCell value={project.data.id} />
              </FieldRow>
              <FieldRow label={t("project.settings.field.name")}>{project.data.name}</FieldRow>
              <FieldRow label={t("project.settings.field.owner")}>
                {formatMissing(project.data.owner_id)}
              </FieldRow>
              <FieldRow label={t("project.settings.field.status")}>
                <span className={`vs-badge vs-badge--project-${project.data.status}`}>
                  {t.enum("project.status", project.data.status)}
                </span>
              </FieldRow>
              <FieldRow label={t("project.settings.field.created.at")}>
                {formatDateTime(project.data.created_at)}
              </FieldRow>
              <FieldRow label={t("project.settings.field.updated.at")}>
                {formatDateTime(project.data.updated_at)}
              </FieldRow>
            </div>
          </section>

          <ProjectForm
            // 用 `updated_at` 做 key：保存成功后详情变了，表单随之重置成服务端的值。
            key={project.data.updated_at}
            project={project.data}
            busy={saveMutation.isPending}
            error={saveMutation.error}
            onSave={(body) => {
              saveMutation.mutate(body);
            }}
            onRetry={() => {
              saveMutation.reset();
            }}
          />
        </>
      ) : null}
    </div>
  );
}

/**
 * 可编辑字段。
 *
 * 表单状态**只**存在本地：保存成功后父组件重新拉详情，`key` 变化让本组件
 * 重建，表单回到服务端给的值（CV-10）。
 */
function ProjectForm({
  project,
  busy,
  error,
  onSave,
  onRetry,
}: {
  project: Project;
  busy: boolean;
  error: unknown;
  onSave: (body: ProjectUpdate) => void;
  onRetry: () => void;
}): JSX.Element {
  const { t } = useI18n();
  const [displayName, setDisplayName] = useState(project.display_name ?? "");
  const [description, setDescription] = useState(project.description ?? "");
  const [settingsText, setSettingsText] = useState(JSON.stringify(project.settings ?? {}, null, 2));
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const submit = (): void => {
    let settings: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(settingsText);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        setSettingsError(t("project.settings.settings.invalid"));
        return;
      }
      settings = parsed as Record<string, unknown>;
    } catch {
      // 本地拦下：不合法就不发请求（CV-08：降级不得白屏，也不许把半成品发出去）。
      setSettingsError(t("project.settings.settings.invalid"));
      return;
    }
    setSettingsError(null);
    onSave({ display_name: displayName, description, settings });
  };

  return (
    <section className="vs-card">
      <h2 className="vs-card__title">{t("project.settings.edit.title")}</h2>
      <p className="vs-card__description">{t("project.settings.edit.hint")}</p>

      <div className="vs-field-grid">
        <FieldRow label={t("project.settings.field.display.name")}>
          <input
            className="vs-input"
            type="text"
            value={displayName}
            disabled={busy}
            aria-label={t("project.settings.field.display.name")}
            onChange={(event) => {
              setDisplayName(event.target.value);
            }}
          />
        </FieldRow>
        <FieldRow label={t("project.settings.field.description")}>
          <textarea
            className="vs-input vs-input--textarea"
            rows={3}
            value={description}
            disabled={busy}
            aria-label={t("project.settings.field.description")}
            onChange={(event) => {
              setDescription(event.target.value);
            }}
          />
        </FieldRow>
        <FieldRow label={t("project.settings.field.settings")}>
          <textarea
            className="vs-input vs-input--textarea"
            rows={6}
            value={settingsText}
            disabled={busy}
            aria-label={t("project.settings.field.settings")}
            onChange={(event) => {
              setSettingsText(event.target.value);
            }}
          />
        </FieldRow>
      </div>

      {settingsError !== null ? (
        <p className="vs-field__error" role="alert">
          {settingsError}
        </p>
      ) : null}

      {error !== null && error !== undefined ? (
        <ErrorState error={error} level="block" onRetry={onRetry} />
      ) : null}

      <div className="vs-page__toolbar">
        <button
          type="button"
          className="vs-button vs-button--primary"
          disabled={busy}
          onClick={() => {
            submit();
          }}
        >
          {t("project.settings.action.save")}
        </button>
        {busy ? <span className="vs-muted">{t("common.loading")}</span> : null}
      </div>
    </section>
  );
}

/**
 * Tab-3 版本与部署。
 *
 * 真源：`docs/platform/console-views.md` §5.3（版本列表 + 部署参数区）。
 *
 * 规则：
 * - **CV-32**：权重分布是**前端聚合**；写入时送**原始 weight**，
 *   前端**不**把归一化后的值写回去（那会破坏后端的归一化基准）。
 * - **CV-33**：Σweight = 0 → "当前无流量分配"，不显示 `NaN%`。
 * - **CV-10**：写操作成功后**重新拉数据**，不做乐观更新。
 * - **VS-22**：版本列表用**服务端 offset 分页**——这里沿用主端点带来的
 *   `versions[]`（详情页的 6 个 Tab 共享同一份 `AgentDetail`，不重复请求主端点）。
 */
import { useMemo, useState } from "react";

import type { AgentDetail, AgentSummary } from "../../../api/agents";
import type { AgentVersion } from "../../../api/versions";
import { DEPLOYMENT_WEIGHT_MAX, DEPLOYMENT_WEIGHT_MIN } from "../../../generated/limits";
import { WeightDistributionChart } from "../../charts/WeightDistributionChart";
import { EmptyState, ErrorState } from "../../Feedback";
import { FieldRow } from "../../FieldRow";
import { IdCell } from "../../IdCell";
import { formatDateTime } from "../../../format/format";
import { useI18n } from "../../../i18n/I18nContext";

export interface VersionsTabProps {
  detail: AgentDetail;
  /** 同智能体 + 同环境的已启用部署行（来自项目列表端点）。 */
  deployments: readonly AgentSummary[];
  /** 写操作的错误（展示在区块级，含 trace_id）。 */
  error?: unknown;
  /** 废弃版本 / 保存部署参数的回调。 */
  readonly onDeprecate: (versionId: string) => void;
  readonly onSaveDeployment: (input: {
    weight: number;
    display_name_override: string;
    config: Record<string, unknown> | undefined;
  }) => void;
  /** 写操作进行中（禁用按钮）。 */
  saving: boolean;
}

export function VersionsTab({
  detail,
  deployments,
  error,
  onDeprecate,
  onSaveDeployment,
  saving,
}: VersionsTabProps): JSX.Element {
  const { t } = useI18n();
  const versions: readonly AgentVersion[] = detail.versions ?? [];

  const [weightText, setWeightText] = useState<string>(
    detail.weight === undefined ? "" : String(detail.weight),
  );
  const [displayNameOverride, setDisplayNameOverride] = useState<string>("");
  const [configText, setConfigText] = useState<string>("");
  const [localError, setLocalError] = useState<string | null>(null);

  /** 分布聚合：同智能体 + 同环境 + 未禁用（CV-32）。 */
  const distribution = useMemo(() => {
    const rows = deployments.filter(
      (row) =>
        row.id === detail.id &&
        row.environment_id === detail.environment_id &&
        row.runtime_status !== "disabled",
    );
    const entries = rows.map((row) => ({
      deploymentId: row.deployment_id ?? row.id,
      label: row.latest_version ?? row.deployment_id ?? row.id,
      weight: row.weight ?? 0,
    }));
    const total = entries.reduce((sum, entry) => sum + entry.weight, 0);
    return { entries, total };
  }, [detail.environment_id, detail.id, deployments]);

  const submit = (): void => {
    const weight = Number(weightText);
    if (
      !Number.isInteger(weight) ||
      weight < DEPLOYMENT_WEIGHT_MIN ||
      weight > DEPLOYMENT_WEIGHT_MAX
    ) {
      setLocalError(
        t("agent.action.weight.hint", {
          min: DEPLOYMENT_WEIGHT_MIN,
          max: DEPLOYMENT_WEIGHT_MAX,
        }),
      );
      return;
    }
    let config: Record<string, unknown> | undefined;
    if (configText.trim() !== "") {
      try {
        const parsed: unknown = JSON.parse(configText);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          setLocalError(t("agent.version.deployment.config.invalid"));
          return;
        }
        config = parsed as Record<string, unknown>;
      } catch {
        setLocalError(t("agent.version.deployment.config.invalid"));
        return;
      }
    }
    setLocalError(null);
    onSaveDeployment({ weight, display_name_override: displayNameOverride, config });
  };

  return (
    <div className="vs-detail">
      <section className="vs-card" aria-label={t("agent.detail.tab.versions")}>
        <h2 className="vs-card__title">{t("agent.detail.tab.versions")}</h2>

        {error !== undefined ? <ErrorState error={error} /> : null}

        {versions.length === 0 ? (
          <EmptyState title={t("agent.version.empty")} />
        ) : (
          <div className="vs-table-wrapper">
            <table className="vs-table">
              <thead>
                <tr>
                  <th scope="col">{t("agent.version.id")}</th>
                  <th scope="col">{t("agent.version.version")}</th>
                  <th scope="col">{t("agent.version.status")}</th>
                  <th scope="col">{t("agent.version.manifest.hash")}</th>
                  <th scope="col">{t("agent.version.changelog")}</th>
                  <th scope="col">{t("agent.version.deprecate.after")}</th>
                  <th scope="col">{t("agent.version.retire.after")}</th>
                  <th scope="col">{t("agent.version.created.at")}</th>
                  <th scope="col" className="vs-table__th--actions">
                    {t("common.actions")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {versions.map((version) => (
                  <tr key={version.id}>
                    <td>
                      <IdCell value={version.id} />
                    </td>
                    <td>{version.version}</td>
                    <td>
                      <span className="vs-badge vs-badge--neutral">
                        {t.enum("version_status", version.status)}
                      </span>
                    </td>
                    <td>
                      {version.manifest_hash === undefined ? (
                        <span className="vs-muted">—</span>
                      ) : (
                        <code className="vs-id__text" title={version.manifest_hash}>
                          {version.manifest_hash}
                        </code>
                      )}
                    </td>
                    <td>
                      {version.changelog === undefined || version.changelog === "" ? (
                        <span className="vs-muted">—</span>
                      ) : (
                        version.changelog
                      )}
                    </td>
                    <td>
                      {version.deprecate_after === undefined ? (
                        <span className="vs-muted">—</span>
                      ) : (
                        formatDateTime(version.deprecate_after)
                      )}
                    </td>
                    <td>
                      {version.retire_after === undefined ? (
                        <span className="vs-muted">—</span>
                      ) : (
                        formatDateTime(version.retire_after)
                      )}
                    </td>
                    <td>{formatDateTime(version.created_at)}</td>
                    <td className="vs-table__td--actions">
                      {version.status === "active" ? (
                        <button
                          type="button"
                          className="vs-button"
                          disabled={saving}
                          onClick={() => {
                            onDeprecate(version.id);
                          }}
                        >
                          {t("agent.version.deprecate")}
                        </button>
                      ) : (
                        <span className="vs-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="vs-card" aria-label={t("agent.version.deployment.params")}>
        <h2 className="vs-card__title">{t("agent.version.deployment.params")}</h2>

        <div className="vs-field-grid">
          <FieldRow label={t("agent.version.deployment.id")}>
            <IdCell value={detail.deployment_id} />
          </FieldRow>
          <FieldRow label={t("agent.version.weight.input")}>
            <input
              className="vs-input"
              type="number"
              min={DEPLOYMENT_WEIGHT_MIN}
              max={DEPLOYMENT_WEIGHT_MAX}
              value={weightText}
              onChange={(event) => {
                setWeightText(event.target.value);
              }}
            />
          </FieldRow>
          <FieldRow label={t("agent.version.display.name.override")}>
            <input
              className="vs-input"
              type="text"
              value={displayNameOverride}
              onChange={(event) => {
                setDisplayNameOverride(event.target.value);
              }}
            />
          </FieldRow>
        </div>

        <label className="vs-field">
          <span className="vs-field__label">{t("agent.version.deployment.config")}</span>
          <textarea
            className="vs-input vs-input--textarea"
            rows={4}
            value={configText}
            placeholder="{}"
            onChange={(event) => {
              setConfigText(event.target.value);
            }}
          />
        </label>

        {localError === null ? null : (
          <p className="vs-field__error" role="alert">
            {localError}
          </p>
        )}

        <div className="vs-row-actions">
          <button
            type="button"
            className="vs-button vs-button--primary"
            disabled={saving || detail.deployment_id === undefined}
            onClick={submit}
          >
            {t("agent.version.save")}
          </button>
        </div>

        <p className="vs-muted">
          {t("agent.action.weight.hint", {
            min: DEPLOYMENT_WEIGHT_MIN,
            max: DEPLOYMENT_WEIGHT_MAX,
          })}
        </p>

        <WeightDistributionChart entries={distribution.entries} total={distribution.total} />
        <p className="vs-muted">{t("agent.detail.distribution.scope")}</p>
      </section>
    </div>
  );
}

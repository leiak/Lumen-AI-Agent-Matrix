/**
 * V-02 列表行的操作区。
 *
 * 规则：
 * - **CV-42**：启用/禁用是**部署行**的动作，作用域是单条 deployment；
 *   智能体级的"置离线/置在线"写的是观测证据，语义不同，**必须是另一枚按钮**。
 * - **CV-10**：写操作一律不做乐观更新；页面在成功后重新拉列表。
 * - **CV-11**：权重取值范围取自 schema（生成物 `src/generated/limits.ts`，
 *   由 `tools/codegen/console-limits.ts` 从 openapi.yaml 生成），
 *   写入时送**原始 weight**，前端**不归一化**（CV-32）。
 * - **CV-32**：当前生效分布由前端基于同 agent + 同环境的已启用部署聚合。
 * - **CV-33**：Σweight = 0 时展示"当前无流量分配"，不显示 `NaN%`。
 */
import { useMemo, useState } from "react";

import type { AgentSummary, AgentUpdate } from "../../api/agents";
import { DEPLOYMENT_WEIGHT_MAX, DEPLOYMENT_WEIGHT_MIN } from "../../generated/limits";
import { formatWeight } from "../../format/format";
import { useI18n } from "../../i18n/I18nContext";
import { Modal } from "../Modal";

export type AgentRowAction =
  | { kind: "enable" }
  | { kind: "disable" }
  | { kind: "offline" }
  | { kind: "online" }
  | { kind: "weight"; weight: number }
  | { kind: "edit"; patch: AgentUpdate }
  | { kind: "delete" };

export interface AgentRowActionsProps {
  agent: AgentSummary;
  /** 同页内同 agent + 同环境的其它部署行（算权重分布用）。 */
  siblings: readonly AgentSummary[];
  /** 详情页地址。 */
  detailHref: string;
  /** 触发写操作；页面负责在成功后重新拉列表（CV-10）。 */
  readonly onAction: (action: AgentRowAction) => void;
  /** 该行是否有写操作在进行中。 */
  busy: boolean;
}

type DialogKind = "weight" | "edit" | "delete" | null;

export function AgentRowActions({
  agent,
  siblings,
  detailHref,
  onAction,
  busy,
}: AgentRowActionsProps): JSX.Element {
  const { t } = useI18n();
  const [dialog, setDialog] = useState<DialogKind>(null);

  const deploymentEnabled = agent.runtime_status !== "disabled";

  return (
    <div className="vs-row-actions">
      <button
        type="button"
        className="vs-button vs-button--ghost"
        disabled={busy}
        onClick={() => {
          onAction({ kind: deploymentEnabled ? "disable" : "enable" });
        }}
      >
        {deploymentEnabled
          ? t("agent.action.disable.deployment")
          : t("agent.action.enable.deployment")}
      </button>

      <button
        type="button"
        className="vs-button vs-button--ghost"
        disabled={busy}
        onClick={() => {
          onAction({ kind: agent.runtime_status === "offline" ? "online" : "offline" });
        }}
      >
        {agent.runtime_status === "offline" ? t("agent.action.online") : t("agent.action.offline")}
      </button>

      <button
        type="button"
        className="vs-button vs-button--ghost"
        disabled={busy}
        onClick={() => {
          setDialog("weight");
        }}
      >
        {t("agent.action.adjust.weight")}
      </button>

      <button
        type="button"
        className="vs-button vs-button--ghost"
        disabled={busy}
        onClick={() => {
          setDialog("edit");
        }}
      >
        {t("agent.action.edit")}
      </button>

      <button
        type="button"
        className="vs-button vs-button--ghost vs-button--danger"
        disabled={busy}
        onClick={() => {
          setDialog("delete");
        }}
      >
        {t("agent.action.delete")}
      </button>

      <a className="vs-button vs-button--ghost" href={detailHref}>
        {t("agent.action.detail")}
      </a>

      {dialog === "weight" ? (
        <WeightDialog
          agent={agent}
          siblings={siblings}
          onCancel={() => {
            setDialog(null);
          }}
          onSubmit={(weight) => {
            setDialog(null);
            onAction({ kind: "weight", weight });
          }}
        />
      ) : null}

      {dialog === "edit" ? (
        <EditAgentDialog
          agent={agent}
          onCancel={() => {
            setDialog(null);
          }}
          onSubmit={(patch) => {
            setDialog(null);
            onAction({ kind: "edit", patch });
          }}
        />
      ) : null}

      {dialog === "delete" ? (
        <Modal
          title={t("agent.action.delete.title")}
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
                  setDialog(null);
                  onAction({ kind: "delete" });
                }}
              >
                {t("common.confirm")}
              </button>
            </>
          }
        >
          <p>{t("agent.action.confirm.delete")}</p>
          <p className="vs-muted">{t("agent.action.delete.hint")}</p>
        </Modal>
      ) : null}
    </div>
  );
}

interface WeightDialogProps {
  agent: AgentSummary;
  siblings: readonly AgentSummary[];
  readonly onCancel: () => void;
  readonly onSubmit: (weight: number) => void;
}

/**
 * 调整灰度权重。
 *
 * **只写原始 weight**（CV-32）：分布是前端聚合的展示口径，
 * 前端归一化后再写回会破坏后端的归一化基准。
 */
function WeightDialog({ agent, siblings, onCancel, onSubmit }: WeightDialogProps): JSX.Element {
  const { t } = useI18n();
  const [value, setValue] = useState<string>(String(agent.weight ?? DEPLOYMENT_WEIGHT_MIN));

  const distribution = useMemo(() => computeDistribution(agent, siblings), [agent, siblings]);

  const parsed = Number(value);
  const invalid =
    !Number.isInteger(parsed) || parsed < DEPLOYMENT_WEIGHT_MIN || parsed > DEPLOYMENT_WEIGHT_MAX;

  return (
    <Modal
      title={t("agent.action.weight.title")}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="vs-button vs-button--secondary" onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="vs-button vs-button--primary"
            disabled={invalid}
            onClick={() => {
              onSubmit(parsed);
            }}
          >
            {t("agent.version.save")}
          </button>
        </>
      }
    >
      <label className="vs-field">
        <span className="vs-field__label">{t("agent.version.weight.input")}</span>
        <input
          className="vs-input"
          type="number"
          inputMode="numeric"
          min={DEPLOYMENT_WEIGHT_MIN}
          max={DEPLOYMENT_WEIGHT_MAX}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
          }}
        />
      </label>
      <p className="vs-muted">
        {t("agent.action.weight.hint", {
          min: DEPLOYMENT_WEIGHT_MIN,
          max: DEPLOYMENT_WEIGHT_MAX,
        })}
      </p>

      <section className="vs-distribution">
        <h3 className="vs-distribution__title">{t("agent.version.distribution")}</h3>
        {distribution.total === 0 ? (
          <p className="vs-muted">{t("agent.version.distribution.empty")}</p>
        ) : (
          <ul className="vs-distribution__list">
            {distribution.entries.map((entry) => (
              <li className="vs-distribution__item" key={entry.deploymentId}>
                <span className="vs-distribution__label">{entry.label}</span>
                <span className="vs-num">{formatWeight(entry.weight)}</span>
                <span className="vs-num vs-muted">
                  {((entry.weight / distribution.total) * 100).toFixed(2)}%
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="vs-muted">{t("agent.action.weight.distribution.hint")}</p>
      </section>
    </Modal>
  );
}

interface DistributionEntry {
  deploymentId: string;
  label: string;
  weight: number;
}

/**
 * 当前生效分布（CV-32）。
 *
 * 同 agent + 同环境 + **已启用**（`runtime_status !== "disabled"`）的部署。
 * Σweight = 0 时返回 `total = 0`，由调用方渲染"当前无流量分配"（CV-33）。
 */
function computeDistribution(
  agent: AgentSummary,
  siblings: readonly AgentSummary[],
): { entries: DistributionEntry[]; total: number } {
  const rows = siblings.filter(
    (row) =>
      row.id === agent.id &&
      row.environment_id === agent.environment_id &&
      row.runtime_status !== "disabled",
  );
  const entries = rows.map((row) => ({
    deploymentId: row.deployment_id ?? row.id,
    label: row.latest_version ?? row.id,
    weight: row.weight ?? 0,
  }));
  const total = entries.reduce((sum, entry) => sum + entry.weight, 0);
  return { entries, total };
}

interface EditAgentDialogProps {
  agent: AgentSummary;
  readonly onCancel: () => void;
  readonly onSubmit: (patch: AgentUpdate) => void;
}

function EditAgentDialog({ agent, onCancel, onSubmit }: EditAgentDialogProps): JSX.Element {
  const { t } = useI18n();
  const [displayName, setDisplayName] = useState(agent.display_name ?? "");
  const [description, setDescription] = useState(agent.description ?? "");
  const [ownerTeam, setOwnerTeam] = useState(agent.owner_team ?? "");
  const [tags, setTags] = useState((agent.tags ?? []).join(", "));

  const submit = (): void => {
    const patch: AgentUpdate = {
      display_name: displayName,
      description,
      owner_team: ownerTeam,
      tags: tags
        .split(",")
        .map((tag) => tag.trim())
        .filter((tag) => tag !== ""),
    };
    onSubmit(patch);
  };

  return (
    <Modal
      title={t("agent.action.edit.title")}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="vs-button vs-button--secondary" onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button type="button" className="vs-button vs-button--primary" onClick={submit}>
            {t("agent.version.save")}
          </button>
        </>
      }
    >
      <label className="vs-field">
        <span className="vs-field__label">{t("agent.detail.display.name")}</span>
        <input
          className="vs-input"
          value={displayName}
          onChange={(event) => {
            setDisplayName(event.target.value);
          }}
        />
      </label>
      <label className="vs-field">
        <span className="vs-field__label">{t("agent.detail.description")}</span>
        <textarea
          className="vs-input"
          rows={3}
          value={description}
          onChange={(event) => {
            setDescription(event.target.value);
          }}
        />
      </label>
      <label className="vs-field">
        <span className="vs-field__label">{t("agent.detail.owner.team")}</span>
        <input
          className="vs-input"
          value={ownerTeam}
          onChange={(event) => {
            setOwnerTeam(event.target.value);
          }}
        />
      </label>
      <label className="vs-field">
        <span className="vs-field__label">{t("agent.detail.tags")}</span>
        <input
          className="vs-input"
          value={tags}
          onChange={(event) => {
            setTags(event.target.value);
          }}
        />
      </label>
    </Modal>
  );
}

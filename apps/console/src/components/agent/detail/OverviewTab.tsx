/**
 * Tab-1 概览。
 *
 * 真源：`docs/platform/console-views.md` §5.1（字段表）+ §5.1.1（两个扩展区块）。
 *
 * 规则：
 * - **CV-06**：数值 0 原样显示，缺失显示 `—`——两者视觉可区分。
 * - **CV-07**：期望态与观测态**分列**，用不同色系与形状的徽章。
 * - **VS-28**：ID 等宽截断，不做本地化变换。
 */
import type { AgentDetail } from "../../../api/agents";
import { FieldRow, MissingValue } from "../../FieldRow";
import { IdCell } from "../../IdCell";
import { StatusBadge } from "../../StatusBadge";
import {
  formatDateTime,
  formatDurationMs,
  formatMissing,
  formatPercent,
  formatWeight,
} from "../../../format/format";
import { useI18n } from "../../../i18n/I18nContext";

export interface OverviewTabProps {
  detail: AgentDetail;
  /** 跳到其它 Tab（能力数 / 版本数 / 依赖数）。 */
  readonly onOpenTab: (tabId: string) => void;
}

export function OverviewTab({ detail, onOpenTab }: OverviewTabProps): JSX.Element {
  const { t } = useI18n();

  return (
    <div className="vs-detail">
      <section className="vs-card" aria-label={t("agent.detail.tab.overview")}>
        {detail.description === undefined ? null : (
          <p className="vs-card__description">{detail.description}</p>
        )}

        {detail.tags === undefined || detail.tags.length === 0 ? null : (
          <div className="vs-tags">
            {detail.tags.map((tag) => (
              <span className="vs-tag" key={tag}>
                {tag}
              </span>
            ))}
          </div>
        )}

        <div className="vs-field-grid">
          <FieldRow label={t("agent.detail.internal.name")}>{detail.name}</FieldRow>
          <FieldRow label={t("agent.column.type")}>
            <span className="vs-badge vs-badge--neutral">{t.enum("type", detail.type)}</span>
          </FieldRow>
          <FieldRow label={t("agent.detail.vendor")}>
            {detail.vendor === undefined ? <MissingValue /> : detail.vendor}
          </FieldRow>
          <FieldRow label={t("agent.detail.owner.team")}>
            {detail.owner_team === undefined ? <MissingValue /> : detail.owner_team}
          </FieldRow>
          <FieldRow label={t("agent.column.expected.status")}>
            <StatusBadge kind="expected" value={detail.status ?? "unknown"} namespace="status" />
          </FieldRow>
          <FieldRow label={t("agent.column.observed.status")}>
            <StatusBadge kind="observed" value={detail.runtime_status} namespace="runtime_status" />
          </FieldRow>
          <FieldRow label={t("agent.detail.latest.version")}>
            {detail.latest_version === undefined ? <MissingValue /> : detail.latest_version}
          </FieldRow>
          <FieldRow label={t("agent.detail.current.deployment")}>
            <IdCell value={detail.deployment_id} />
          </FieldRow>
          <FieldRow label={t("agent.detail.current.version")}>
            <IdCell value={detail.version_id} />
          </FieldRow>
          <FieldRow label={t("agent.detail.environment")}>
            <IdCell value={detail.environment_id} />
          </FieldRow>
          <FieldRow label={t("agent.detail.weight")}>
            <span className="vs-num">{formatWeight(detail.weight)}</span>
          </FieldRow>
          <FieldRow label={t("agent.detail.qps")}>
            <span className="vs-num">{formatMissing(detail.qps)}</span>
          </FieldRow>
          <FieldRow label={t("agent.detail.error.rate")}>
            <span className="vs-num">{formatPercent(detail.error_rate)}</span>
          </FieldRow>
          <FieldRow label={t("agent.detail.p99.latency")}>
            <span className="vs-num">{formatDurationMs(detail.p99_latency_ms)}</span>
          </FieldRow>
          <FieldRow label={t("agent.detail.last.heartbeat")}>
            {detail.last_heartbeat_at === undefined ? (
              <MissingValue />
            ) : (
              <time dateTime={detail.last_heartbeat_at} title={detail.last_heartbeat_at}>
                {formatDateTime(detail.last_heartbeat_at)}
              </time>
            )}
          </FieldRow>
          <FieldRow label={t("agent.detail.agent.id")}>
            <IdCell value={detail.id} />
          </FieldRow>
        </div>

        <div className="vs-field-grid">
          <FieldRow label={t("agent.detail.capability.count")}>
            <button
              type="button"
              className="vs-button vs-button--ghost"
              onClick={() => {
                onOpenTab("capabilities");
              }}
            >
              <span className="vs-num">{detail.capabilities?.length ?? 0}</span>
            </button>
          </FieldRow>
          <FieldRow label={t("agent.detail.version.count")}>
            <button
              type="button"
              className="vs-button vs-button--ghost"
              onClick={() => {
                onOpenTab("versions");
              }}
            >
              <span className="vs-num">{detail.versions?.length ?? 0}</span>
            </button>
          </FieldRow>
          <FieldRow label={t("agent.detail.dependency.count")}>
            <button
              type="button"
              className="vs-button vs-button--ghost"
              onClick={() => {
                onOpenTab("dependencies");
              }}
            >
              <span className="vs-num">{detail.dependencies?.length ?? 0}</span>
            </button>
          </FieldRow>
        </div>
      </section>

      <section className="vs-card" aria-label={t("agent.detail.endpoints")}>
        <h2 className="vs-card__title">{t("agent.detail.endpoints")}</h2>
        {detail.endpoints === undefined ? (
          <p className="vs-muted">{t("agent.detail.endpoints.absent")}</p>
        ) : (
          <div className="vs-field-grid">
            <FieldRow label={t("agent.detail.base.url")}>
              {detail.endpoints.base_url === undefined ? (
                <MissingValue />
              ) : (
                <code>{detail.endpoints.base_url}</code>
              )}
            </FieldRow>
            <FieldRow label={t("agent.detail.invoke.path")}>
              {detail.endpoints.invoke_path === undefined ? (
                <MissingValue />
              ) : (
                <code>{detail.endpoints.invoke_path}</code>
              )}
            </FieldRow>
            <FieldRow label={t("agent.detail.health.path")}>
              {detail.endpoints.health_path === undefined ? (
                <MissingValue />
              ) : (
                <code>{detail.endpoints.health_path}</code>
              )}
            </FieldRow>
            <FieldRow label={t("agent.detail.contract.mode")}>
              {detail.endpoints.contract_mode === undefined ? (
                <MissingValue />
              ) : (
                <span className="vs-badge vs-badge--neutral">
                  {t.enum("contract_mode", detail.endpoints.contract_mode)}
                </span>
              )}
            </FieldRow>
            <FieldRow label={t("agent.detail.adapter")}>
              {/* `contract_mode = native` 时后端不下发 adapter —— 显示缺失符而不是留白。 */}
              {detail.endpoints.adapter === undefined ? <MissingValue /> : detail.endpoints.adapter}
            </FieldRow>
          </div>
        )}
      </section>

      <section className="vs-card" aria-label={t("agent.detail.credential.status")}>
        <h2 className="vs-card__title">{t("agent.detail.credential.status")}</h2>
        {detail.credential_status === undefined ? (
          <p className="vs-muted">{t("agent.detail.credential.status.absent")}</p>
        ) : (
          <div className="vs-field-grid">
            <FieldRow label={t("agent.detail.inbound.count")}>
              <span className="vs-num">{detail.credential_status.inbound_count ?? 0}</span>
            </FieldRow>
            <FieldRow label={t("agent.detail.outbound.count")}>
              <span className="vs-num">{detail.credential_status.outbound_count ?? 0}</span>
            </FieldRow>
            <FieldRow label={t("agent.detail.expiring.at")}>
              {detail.credential_status.expiring_at === undefined ? (
                <MissingValue />
              ) : (
                <time
                  dateTime={detail.credential_status.expiring_at}
                  title={detail.credential_status.expiring_at}
                >
                  {formatDateTime(detail.credential_status.expiring_at)}
                </time>
              )}
            </FieldRow>
          </div>
        )}
      </section>
    </div>
  );
}

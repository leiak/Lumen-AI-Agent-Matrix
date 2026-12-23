/**
 * Tab-5 凭证。
 *
 * 真源：`docs/platform/console-views.md` §5.5。
 *
 * 规则：
 * - **CV-15**：凭证明文**永不显示**在列表里；轮换后的新明文**只弹一次**，
 *   关闭即消失，不进缓存、不进 URL、不进日志。
 * - **CV-43**：新建凭证必须让用户**选方向**；入向分支**不提供**
 *   `secret_ref` 与 `header` 输入框（平台不接受，见 SC-29）。
 * - **轮换的双活窗口按方向分叉**：只有入向有窗口，出向立即作废（SC-22）。
 * - 吊销**立即生效**，不等双活窗口（泄露应急）。
 */
import { useState } from "react";

import type { Credential, CredentialDirection, CredentialType } from "../../../api/credentials";
import { EmptyState, ErrorState } from "../../Feedback";
import { IdCell } from "../../IdCell";
import { Modal } from "../../Modal";
import { formatDateTime } from "../../../format/format";
import { useI18n } from "../../../i18n/I18nContext";

export interface CredentialsTabProps {
  credentials: readonly Credential[] | undefined;
  /** 列表加载错误。 */
  error?: unknown;
  /** 写操作错误。 */
  mutationError?: unknown;
  /** 轮换成功：把一次性明文交给上层弹窗。 */
  readonly onRotate: (credentialId: string) => void;
  readonly onRevoke: (credentialId: string) => void;
  readonly onCreate: (input: {
    direction: CredentialDirection;
    type: CredentialType;
    secret_ref?: string;
    header?: string;
  }) => void;
  busy: boolean;
}

export function CredentialsTab({
  credentials,
  error,
  mutationError,
  onRotate,
  onRevoke,
  onCreate,
  busy,
}: CredentialsTabProps): JSX.Element {
  const { t } = useI18n();
  const [revokeTarget, setRevokeTarget] = useState<Credential | null>(null);
  const [creating, setCreating] = useState(false);
  const [direction, setDirection] = useState<CredentialDirection>("inbound");
  const [type, setType] = useState<CredentialType>("api_key");
  const [secretRef, setSecretRef] = useState<string>("");
  const [header, setHeader] = useState<string>("");

  if (error !== undefined) {
    return <ErrorState error={error} />;
  }

  return (
    <div className="vs-detail">
      <section className="vs-card" aria-label={t("agent.detail.tab.credentials")}>
        <div className="vs-card__header">
          <h2 className="vs-card__title">{t("agent.detail.tab.credentials")}</h2>
          <button
            type="button"
            className="vs-button vs-button--primary"
            disabled={busy}
            onClick={() => {
              setCreating(true);
            }}
          >
            {t("agent.credential.create")}
          </button>
        </div>

        {mutationError !== undefined ? <ErrorState error={mutationError} /> : null}

        {credentials === undefined || credentials.length === 0 ? (
          <EmptyState title={t("agent.credential.empty")} />
        ) : (
          <div className="vs-table-wrapper">
            <table className="vs-table">
              <thead>
                <tr>
                  <th scope="col">{t("agent.credential.id")}</th>
                  <th scope="col">{t("agent.credential.direction")}</th>
                  <th scope="col">{t("agent.credential.type")}</th>
                  <th scope="col">{t("agent.credential.key.prefix")}</th>
                  <th scope="col">{t("agent.credential.status")}</th>
                  <th scope="col">{t("agent.credential.expires.at")}</th>
                  <th scope="col">{t("agent.credential.last.used.at")}</th>
                  <th scope="col">{t("agent.credential.created.at")}</th>
                  <th scope="col" className="vs-table__th--actions">
                    {t("common.actions")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {credentials.map((credential) => (
                  <tr key={credential.id}>
                    <td>
                      <IdCell value={credential.id} />
                    </td>
                    <td>
                      <span className="vs-badge vs-badge--neutral">
                        {t.enum("credential_direction", credential.direction)}
                      </span>
                    </td>
                    <td>
                      {/* 类型是标识符的一部分，不做本地化变换（VS-28）。 */}
                      <code>{credential.type}</code>
                    </td>
                    <td>
                      <code className="vs-id__text">{credential.key_prefix}</code>
                    </td>
                    <td>
                      <span className="vs-badge vs-badge--neutral">
                        {t.enum("credential_status", credential.status)}
                      </span>
                    </td>
                    <td>
                      {credential.expires_at === undefined ? (
                        <span className="vs-muted">—</span>
                      ) : (
                        formatDateTime(credential.expires_at)
                      )}
                    </td>
                    <td>
                      {credential.last_used_at === undefined ? (
                        <span className="vs-muted">—</span>
                      ) : (
                        formatDateTime(credential.last_used_at)
                      )}
                    </td>
                    <td>{formatDateTime(credential.created_at)}</td>
                    <td className="vs-table__td--actions">
                      <div className="vs-row-actions">
                        <button
                          type="button"
                          className="vs-button"
                          disabled={busy}
                          onClick={() => {
                            onRotate(credential.id);
                          }}
                        >
                          {t("agent.credential.rotate")}
                        </button>
                        <button
                          type="button"
                          className="vs-button vs-button--danger"
                          disabled={busy}
                          onClick={() => {
                            setRevokeTarget(credential);
                          }}
                        >
                          {t("agent.credential.revoke")}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="vs-muted">{t("agent.credential.rotate.hint")}</p>
      </section>

      {revokeTarget === null ? null : (
        <Modal
          title={t("agent.credential.revoke")}
          onClose={() => {
            setRevokeTarget(null);
          }}
          footer={
            <>
              <button
                type="button"
                className="vs-button"
                onClick={() => {
                  setRevokeTarget(null);
                }}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="vs-button vs-button--danger"
                disabled={busy}
                onClick={() => {
                  onRevoke(revokeTarget.id);
                  setRevokeTarget(null);
                }}
              >
                {t("common.confirm")}
              </button>
            </>
          }
        >
          <p>{t("agent.credential.confirm.revoke")}</p>
        </Modal>
      )}

      {creating ? (
        <Modal
          title={t("agent.credential.create")}
          onClose={() => {
            setCreating(false);
          }}
          footer={
            <>
              <button
                type="button"
                className="vs-button"
                onClick={() => {
                  setCreating(false);
                }}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="vs-button vs-button--primary"
                disabled={busy}
                onClick={() => {
                  onCreate({
                    direction,
                    type,
                    ...(direction === "outbound" && secretRef.trim() !== ""
                      ? { secret_ref: secretRef.trim() }
                      : {}),
                    ...(direction === "outbound" && header.trim() !== ""
                      ? { header: header.trim() }
                      : {}),
                  });
                  setCreating(false);
                }}
              >
                {t("common.confirm")}
              </button>
            </>
          }
        >
          {/* CV-43：方向决定请求体的分支，所以必须先选方向。 */}
          <label className="vs-field">
            <span className="vs-field__label">{t("agent.credential.direction")}</span>
            <select
              className="vs-select"
              value={direction}
              onChange={(event) => {
                setDirection(event.target.value as CredentialDirection);
              }}
            >
              <option value="inbound">{t("agent.credential.direction.inbound")}</option>
              <option value="outbound">{t("agent.credential.direction.outbound")}</option>
            </select>
          </label>

          <label className="vs-field">
            <span className="vs-field__label">{t("agent.credential.type")}</span>
            <select
              className="vs-select"
              value={type}
              onChange={(event) => {
                setType(event.target.value as CredentialType);
              }}
            >
              <option value="api_key">api_key</option>
              <option value="oauth2">oauth2</option>
              <option value="mtls">mtls</option>
            </select>
          </label>

          {direction === "outbound" ? (
            <>
              <label className="vs-field">
                <span className="vs-field__label">{t("agent.config.secret.ref")}</span>
                <input
                  className="vs-input"
                  type="text"
                  value={secretRef}
                  onChange={(event) => {
                    setSecretRef(event.target.value);
                  }}
                />
              </label>
              <label className="vs-field">
                <span className="vs-field__label">{t("agent.credential.header")}</span>
                <input
                  className="vs-input"
                  type="text"
                  value={header}
                  onChange={(event) => {
                    setHeader(event.target.value);
                  }}
                />
              </label>
            </>
          ) : (
            <p className="vs-muted">{t("agent.credential.inbound.no.secret.ref")}</p>
          )}
        </Modal>
      ) : null}
    </div>
  );
}

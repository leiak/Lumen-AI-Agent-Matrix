/**
 * V-13 自举凭证。
 *
 * 真源：`docs/platform/console-views.md` §12.6、
 * `docs/contracts/openapi.yaml` 的 `BootstrapCredential` /
 * `BootstrapCredentialCreate` 与 `listBootstrapCredentials` /
 * `createBootstrapCredential` / `revokeBootstrapCredential`。
 *
 * ## 这是**租户级**资源（规则 CV-45 / CV-46 / CV-47）
 *
 * - **作用面是租户**：凭证落库为 `type='bootstrap'` / `scope='tenant'`，
 *   路径里的 `project_id` 只决定**谁能看 / 谁能签发**与审计归属，
 *   **不收窄**这把 key 的作用面。所以列表**按租户返回**，控制台**不得**
 *   加一个"项目过滤"控件——同一租户下换到另一个项目，看到的是同一份列表。
 * - **明文只出现一次**（AS-22）：落库的只有哈希与前缀，之后任何接口都拿不回
 *   明文。控制台因此在签发后把明文单独摆出来，并要求用户确认"已保存"。
 * - **吊销立即生效**（AS-31）：没有双活窗口、没有 `grace_until`，因此**没有**
 *   "轮换"按钮——重新签发一把新的才是唯一的换钥方式。
 * - **有效期由服务端定死**（AS-30）：请求体可以要**更早**的 `expires_at`，
 *   但不能延长；超限返回 `10001`，前端**不得**静默截断到上限（CV-47）。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router-dom";

import { useApiClient } from "../api/ApiContext";
import {
  type BootstrapCredential,
  type BootstrapCredentialCreate,
  type BootstrapCredentialWithSecret,
  createBootstrapCredential,
  listBootstrapCredentials,
  revokeBootstrapCredential,
} from "../api/bootstrap-credentials";
import { CopyButton } from "../components/CopyButton";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { IdCell } from "../components/IdCell";
import { Modal } from "../components/Modal";
import { Pagination } from "../components/Pagination";
import { formatDateTime, MISSING_VALUE } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

type DialogState = { kind: "issue" } | { kind: "revoke"; credential: BootstrapCredential } | null;

export function BootstrapCredentialListPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { t } = useI18n();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [dialog, setDialog] = useState<DialogState>(null);
  /** 刚签发出来的明文——**只在这里放一会儿**，关掉就没了（AS-22）。 */
  const [issued, setIssued] = useState<BootstrapCredentialWithSecret | null>(null);

  const query = useQuery({
    queryKey: ["bootstrap-credentials", projectId, page, pageSize],
    queryFn: ({ signal }) =>
      listBootstrapCredentials(client, projectId, { page, page_size: pageSize }, signal),
    // VS-21：刷新时保留旧数据，不清空。
    placeholderData: (previous) => previous,
  });

  const invalidate = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ["bootstrap-credentials", projectId] });
  };

  const issueMutation = useMutation({
    mutationFn: (body: BootstrapCredentialCreate) =>
      createBootstrapCredential(client, projectId, body),
    onSuccess: async (created) => {
      // 明文**只**在这里取一次：先摆给用户，再刷列表。
      setIssued(created);
      await invalidate();
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (credentialId: string) =>
      revokeBootstrapCredential(client, projectId, credentialId),
    onSuccess: invalidate,
  });

  const mutationError = issueMutation.error ?? revokeMutation.error;
  const busy = issueMutation.isPending || revokeMutation.isPending;

  const items = query.data?.items ?? [];

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">{t("bootstrap.title")}</h1>
        <p className="vs-page__subtitle">{t("bootstrap.subtitle")}</p>
        <p className="vs-page__hint">{t("bootstrap.hint.tenant")}</p>
      </header>

      <div className="vs-page__toolbar">
        <button
          type="button"
          className="vs-button vs-button--primary"
          onClick={() => {
            setDialog({ kind: "issue" });
          }}
        >
          {t("bootstrap.action.issue")}
        </button>
      </div>

      {issued !== null ? (
        <section className="vs-card vs-card--issued" role="status">
          <h2 className="vs-card__title">{t("bootstrap.issued.title")}</h2>
          <p className="vs-card__description">{t("bootstrap.issued.hint")}</p>
          <div className="vs-issued__key">
            <code className="vs-code vs-code--wrap">{issued.key}</code>
            <CopyButton
              value={issued.key}
              label={t("bootstrap.issued.copy")}
              copiedLabel={t("common.copied")}
            />
          </div>
          <p className="vs-issued__warning">{t("bootstrap.issue.warning")}</p>
          <div className="vs-page__toolbar">
            <button
              type="button"
              className="vs-button vs-button--secondary"
              onClick={() => {
                // 关掉就把明文从内存里清掉——平台侧再也拿不回来（AS-22）。
                setIssued(null);
              }}
            >
              {t("bootstrap.issued.dismiss")}
            </button>
          </div>
        </section>
      ) : null}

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
            issueMutation.reset();
            revokeMutation.reset();
          }}
        />
      ) : null}

      {query.isPending ? <SkeletonRows rows={5} columns={8} /> : null}

      {query.isSuccess ? (
        items.length === 0 ? (
          <EmptyState title={t("bootstrap.empty")} description={t("bootstrap.empty.hint")} />
        ) : (
          <>
            <div className="vs-table-wrapper">
              <table className="vs-table">
                <caption className="visually-hidden">{t("bootstrap.title")}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="vs-table__th">
                      {t("bootstrap.column.id")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("bootstrap.column.type")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("bootstrap.column.scope")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("bootstrap.column.status")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("bootstrap.column.key.prefix")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("bootstrap.column.expires.at")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("bootstrap.column.last.used.at")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("bootstrap.column.created.at")}
                    </th>
                    <th scope="col" className="vs-table__th vs-table__th--actions">
                      {t("common.actions")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((credential) => (
                    <tr key={credential.id}>
                      <td className="vs-table__td">
                        <IdCell value={credential.id} />
                      </td>
                      <td className="vs-table__td">
                        <code className="vs-code--inline">{credential.type}</code>
                      </td>
                      <td className="vs-table__td">
                        <span className="vs-badge vs-badge--bootstrap-scope">
                          {credential.scope}
                        </span>
                      </td>
                      <td className="vs-table__td">
                        <span className={`vs-badge vs-badge--bootstrap-${credential.status}`}>
                          {t.enum("bootstrap.status", credential.status)}
                        </span>
                      </td>
                      <td className="vs-table__td">
                        <code className="vs-code--inline">{credential.key_prefix}</code>
                      </td>
                      <td className="vs-table__td">{formatDateTime(credential.expires_at)}</td>
                      <td className="vs-table__td">
                        {credential.last_used_at === undefined ? (
                          <span className="vs-muted">{MISSING_VALUE}</span>
                        ) : (
                          formatDateTime(credential.last_used_at)
                        )}
                      </td>
                      <td className="vs-table__td">{formatDateTime(credential.created_at)}</td>
                      <td className="vs-table__td vs-table__td--actions">
                        <div className="vs-row-actions">
                          <button
                            type="button"
                            className="vs-button vs-button--ghost vs-button--danger"
                            disabled={busy}
                            onClick={() => {
                              setDialog({ kind: "revoke", credential });
                            }}
                          >
                            {t("bootstrap.action.revoke")}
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

      {dialog !== null && dialog.kind === "issue" ? (
        <BootstrapIssueDialog
          busy={busy}
          onCancel={() => {
            setDialog(null);
          }}
          onSubmit={(body) => {
            setDialog(null);
            issueMutation.mutate(body);
          }}
        />
      ) : null}

      {dialog !== null && dialog.kind === "revoke" ? (
        <Modal
          title={t("bootstrap.revoke.title")}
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
                  const credentialId = dialog.credential.id;
                  setDialog(null);
                  revokeMutation.mutate(credentialId);
                }}
              >
                {t("common.confirm")}
              </button>
            </>
          }
        >
          <p>{t("bootstrap.revoke.hint", { prefix: dialog.credential.key_prefix })}</p>
          {/* CV-46：自举凭证没有双活窗口——不渲染任何"宽限期"文案。 */}
          <p className="vs-muted">{t("bootstrap.revoke.no.window")}</p>
        </Modal>
      ) : null}
    </div>
  );
}

/**
 * 签发自举凭证。
 *
 * `expires_at` 是**可选**的：填了就只能比服务端上限**更早**（AS-30）。
 * 前端**不**知道上限是多少，所以**不**做截断、**不**预判——填了就原样发，
 * 超限由服务端回 `10001`（CV-47）。
 */
function BootstrapIssueDialog({
  busy,
  onCancel,
  onSubmit,
}: {
  busy: boolean;
  onCancel: () => void;
  onSubmit: (body: BootstrapCredentialCreate) => void;
}): JSX.Element {
  const { t } = useI18n();
  const [expiresAt, setExpiresAt] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = (): void => {
    if (expiresAt === "") {
      onSubmit({});
      return;
    }
    const parsed = new Date(expiresAt);
    if (Number.isNaN(parsed.getTime())) {
      setError(t("bootstrap.issue.expires.at.invalid"));
      return;
    }
    setError(null);
    onSubmit({ expires_at: parsed.toISOString() });
  };

  return (
    <Modal
      title={t("bootstrap.issue.title")}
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
      <p>{t("bootstrap.issue.hint")}</p>
      {/* CV-45：签发前就把爆炸半径摆出来。 */}
      <p className="vs-issued__warning">{t("bootstrap.issue.warning")}</p>
      <div className="vs-field">
        <label className="vs-field__label" htmlFor="bootstrap-issue-expires-at">
          {t("bootstrap.issue.expires.at")}
        </label>
        <input
          id="bootstrap-issue-expires-at"
          className="vs-input"
          type="datetime-local"
          value={expiresAt}
          disabled={busy}
          onChange={(event) => {
            setExpiresAt(event.target.value);
          }}
        />
        <span className="vs-field__label">{t("bootstrap.issue.expires.at.hint")}</span>
      </div>
      {error !== null ? (
        <p className="vs-field__error" role="alert">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}

/**
 * V-11c 成员管理。
 *
 * 真源：`docs/platform/console-views.md` §12.5（V-11c 成员管理）、
 * `docs/contracts/openapi.yaml` 的 `Member` / `MemberUpsert` 与
 * `listMembers` / `upsertMember` / `removeMember`；
 * `docs/security/roles-permissions.md` §2（角色闭集）。
 *
 * ## 角色闭集**逐字**来自契约（规则 CV-39）
 *
 * 只有 6 个：`project_owner` / `project_admin` / `developer` / `operator` /
 * `invoker` / `viewer`。注意前两个**带 `project_` 前缀**——早期文档里写过
 * `owner` / `admin`，那是**错的**。控制台**不得**自行增删角色名：多一个名字
 * 就意味着用户能选出一个服务端不认的角色，少一个就意味着某个角色的人
 * 没法被管理。
 *
 * ## 前端**不预判**角色高低
 *
 * 服务端有三条硬约束（RP-10）：
 *
 * - 目标角色**不得高于**操作者自己的角色 → `40004`；
 * - 授予 `project_owner` 一律拒绝 → `40004`；
 * - 降级 / 移除**最后一个** owner → `10005`（项目必须至少留一个 owner）。
 *
 * 控制台**不**在表单里复刻这些规则（CV-01）——它只把角色做成下拉，
 * 失败时原样展示服务端的消息。
 *
 * ## 添加与改角色是**同一个端点**
 *
 * `PUT /members/{user_id}` 有则改角色、无则建一条——所以控制台也只给
 * **一个**「添加 / 修改」入口（规则 CV-52：行级入口只在「操作」列）。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router-dom";

import { useApiClient } from "../api/ApiContext";
import {
  type Member,
  type MemberRole,
  type MemberUpsert,
  MEMBER_ROLES,
  listMembers,
  removeMember,
  upsertMember,
} from "../api/members";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { IdCell } from "../components/IdCell";
import { Modal } from "../components/Modal";
import { Pagination } from "../components/Pagination";
import { formatDateTime, formatMissing } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

type DialogState = { kind: "upsert"; member?: Member } | { kind: "remove"; member: Member } | null;

export function MemberListPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { t } = useI18n();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [dialog, setDialog] = useState<DialogState>(null);

  const query = useQuery({
    queryKey: ["members", projectId, page, pageSize],
    queryFn: ({ signal }) => listMembers(client, projectId, { page, page_size: pageSize }, signal),
    // VS-21：刷新时保留旧数据，不清空。
    placeholderData: (previous) => previous,
  });

  const invalidate = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ["members", projectId] });
  };

  const upsertMutation = useMutation({
    mutationFn: (input: { userId: string; body: MemberUpsert }) =>
      upsertMember(client, projectId, input.userId, input.body),
    onSuccess: invalidate,
  });

  const removeMutation = useMutation({
    mutationFn: (userId: string) => removeMember(client, projectId, userId),
    onSuccess: invalidate,
  });

  const mutationError = upsertMutation.error ?? removeMutation.error;
  const busy = upsertMutation.isPending || removeMutation.isPending;

  const items = query.data?.items ?? [];

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">{t("member.title")}</h1>
        <p className="vs-page__subtitle">{t("member.subtitle")}</p>
      </header>

      <div className="vs-page__toolbar">
        <button
          type="button"
          className="vs-button vs-button--primary"
          onClick={() => {
            setDialog({ kind: "upsert" });
          }}
        >
          {t("member.action.add")}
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
            upsertMutation.reset();
            removeMutation.reset();
          }}
        />
      ) : null}

      {query.isPending ? <SkeletonRows rows={5} columns={5} /> : null}

      {query.isSuccess ? (
        items.length === 0 ? (
          <EmptyState title={t("member.empty")} description={t("member.empty.hint")} />
        ) : (
          <>
            <div className="vs-table-wrapper">
              <table className="vs-table">
                <caption className="visually-hidden">{t("member.title")}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="vs-table__th">
                      {t("member.column.id")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("member.column.project")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("member.column.user")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("member.column.role")}
                    </th>
                    <th scope="col" className="vs-table__th">
                      {t("member.column.created.at")}
                    </th>
                    <th scope="col" className="vs-table__th vs-table__th--actions">
                      {t("common.actions")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((member) => (
                    <tr key={member.id}>
                      <td className="vs-table__td">
                        <IdCell value={member.id} />
                      </td>
                      <td className="vs-table__td">{formatMissing(member.project_id)}</td>
                      <td className="vs-table__td">
                        <code className="vs-code--inline">{member.user_id}</code>
                      </td>
                      <td className="vs-table__td">
                        <span className={`vs-badge vs-badge--member-${member.role}`}>
                          {t.enum("member.role", member.role)}
                        </span>
                      </td>
                      <td className="vs-table__td">{formatDateTime(member.created_at)}</td>
                      <td className="vs-table__td vs-table__td--actions">
                        <div className="vs-row-actions">
                          <button
                            type="button"
                            className="vs-button vs-button--ghost"
                            disabled={busy}
                            onClick={() => {
                              setDialog({ kind: "upsert", member });
                            }}
                          >
                            {t("member.action.change.role")}
                          </button>
                          <button
                            type="button"
                            className="vs-button vs-button--ghost vs-button--danger"
                            disabled={busy}
                            onClick={() => {
                              setDialog({ kind: "remove", member });
                            }}
                          >
                            {t("member.action.remove")}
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

      {dialog !== null && dialog.kind === "upsert" ? (
        <MemberUpsertDialog
          member={dialog.member}
          busy={busy}
          onCancel={() => {
            setDialog(null);
          }}
          onSubmit={(userId, body) => {
            setDialog(null);
            upsertMutation.mutate({ userId, body });
          }}
        />
      ) : null}

      {dialog !== null && dialog.kind === "remove" ? (
        <Modal
          title={t("member.remove.title")}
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
                  const userId = dialog.member.user_id;
                  setDialog(null);
                  removeMutation.mutate(userId);
                }}
              >
                {t("common.confirm")}
              </button>
            </>
          }
        >
          <p>{t("member.remove.hint", { user: dialog.member.user_id })}</p>
        </Modal>
      ) : null}
    </div>
  );
}

/**
 * 添加 / 修改成员角色。
 *
 * 有 `member` 就是改角色（用户 ID 不可改——它是 OIDC `sub`），没有就是添加。
 * 角色下拉的**可选项**来自契约闭集，前端不增删（CV-39）。
 */
function MemberUpsertDialog({
  member,
  busy,
  onCancel,
  onSubmit,
}: {
  member?: Member;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (userId: string, body: MemberUpsert) => void;
}): JSX.Element {
  const { t } = useI18n();
  const [userId, setUserId] = useState(member?.user_id ?? "");
  const [role, setRole] = useState<MemberRole>(member?.role ?? "viewer");
  const [error, setError] = useState<string | null>(null);

  const submit = (): void => {
    if (userId.trim() === "") {
      setError(t("member.form.user.required"));
      return;
    }
    setError(null);
    onSubmit(userId, { role });
  };

  return (
    <Modal
      title={member === undefined ? t("member.form.add.title") : t("member.form.change.role.title")}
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
      {member === undefined ? null : (
        <div className="vs-field">
          <span className="vs-field__label">{t("member.form.user")}</span>
          <code className="vs-code--inline">{member.user_id}</code>
        </div>
      )}

      {member === undefined ? (
        <div className="vs-field">
          <label className="vs-field__label" htmlFor="member-upsert-user">
            {t("member.form.user")}
          </label>
          <input
            id="member-upsert-user"
            className="vs-input"
            type="text"
            value={userId}
            disabled={busy}
            onChange={(event) => {
              setUserId(event.target.value);
            }}
          />
        </div>
      ) : null}

      <div className="vs-field">
        <label className="vs-field__label" htmlFor="member-upsert-role">
          {t("member.form.role")}
        </label>
        <select
          id="member-upsert-role"
          className="vs-select"
          value={role}
          disabled={busy}
          onChange={(event) => {
            setRole(event.target.value as MemberRole);
          }}
        >
          {MEMBER_ROLES.map((option) => (
            <option value={option} key={option}>
              {t.enum("member.role", option)}
            </option>
          ))}
        </select>
      </div>

      {error !== null ? (
        <p className="vs-field__error" role="alert">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}

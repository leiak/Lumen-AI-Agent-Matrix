/**
 * 项目成员（V-11c）。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `Member` / `MemberUpsert` schema 与
 * `listMembers` / `upsertMember` / `removeMember` 端点；
 * `docs/security/roles-permissions.md` §2（角色闭集）。
 *
 * ## 角色闭集**逐字**来自契约（规则 CV-39）
 *
 * 角色只有 6 个：`project_owner` / `project_admin` / `developer` / `operator` /
 * `invoker` / `viewer`。注意前两个**带 `project_` 前缀**——早期文档里写过
 * `owner` / `admin`，那是**错的**（真源见 glossary §5 与 DDL 的 CHECK 约束）。
 *
 * 控制台**不得**自行增删角色名：多一个名字就意味着用户能选出一个服务端
 * 不认的角色（`10001`），少一个就意味着某个角色的人没法被管理。
 *
 * ## 前端**不预判**角色高低
 *
 * 服务端有两条硬约束（RP-10）：
 *
 * - 目标角色**不得高于**操作者自己的角色 → `40004`；
 * - 授予 `project_owner` 一律拒绝 → `40004`；
 * - 降级**最后一个** owner → `10005`（项目必须至少留一个 owner）。
 *
 * 控制台**不**在表单里把这些规则复刻一遍（CV-01）——它只把角色做成下拉，
 * 失败时原样展示服务端的消息。
 */
import type { ApiClient } from "./client";
import type { Page } from "./page";

/** 项目角色闭集（契约 `Member.role`，与 `roles-permissions.md` §2 逐字一致）。 */
export const MEMBER_ROLES = [
  "project_owner",
  "project_admin",
  "developer",
  "operator",
  "invoker",
  "viewer",
] as const;

export type MemberRole = (typeof MEMBER_ROLES)[number];

/** 项目成员。 */
export interface Member {
  readonly id: string;
  readonly project_id: string;
  /** 用户的 OIDC `sub`（不是平台自建 ID）。 */
  readonly user_id: string;
  readonly role: MemberRole;
  readonly created_at: string;
}

/** 成员写入体（契约 `MemberUpsert`，`additionalProperties: false`）。 */
export interface MemberUpsert {
  readonly role: MemberRole;
}

/** 移除成员的结果。 */
export interface MemberRemoveResult {
  readonly id: string;
  readonly project_id: string;
  readonly user_id: string;
}

/** 列出项目成员（offset 分页）。 */
export async function listMembers(
  client: ApiClient,
  projectId: string,
  query: { page?: number; page_size?: number } = {},
  signal?: AbortSignal,
): Promise<Page<Member>> {
  return client.request<Page<Member>>(`/v1/projects/${projectId}/members`, {
    query: { ...query },
    signal,
  });
}

/** 添加或更新成员角色（`PUT`——同一个端点做新增与改角色）。 */
export async function upsertMember(
  client: ApiClient,
  projectId: string,
  userId: string,
  body: MemberUpsert,
): Promise<Member> {
  return client.request<Member>(`/v1/projects/${projectId}/members/${userId}`, {
    method: "PUT",
    body,
  });
}

/** 移除成员。 */
export async function removeMember(
  client: ApiClient,
  projectId: string,
  userId: string,
): Promise<MemberRemoveResult> {
  return client.request<MemberRemoveResult>(`/v1/projects/${projectId}/members/${userId}`, {
    method: "DELETE",
  });
}

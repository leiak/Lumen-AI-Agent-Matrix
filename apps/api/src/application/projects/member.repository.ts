/**
 * 项目成员（`project_members`）的**持久化端口**（Port）。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `project_members` 表
 *     （`role` 的 CHECK 六值、`uq_project_members` 唯一键）；
 *   - `docs/security/roles-permissions.md` §4.2 **RP-10**（角色等级）、
 *     §5.1 Step 1（**表是真源**，AS-11）；
 *   - `docs/platform/audit-events.md` §5（`member.add` / `member.remove` /
 *     `member.role_change` 三个动作）。
 *
 * ## 为什么这张表是 RBAC 的真源
 *
 * AS-11：「claim 是缓存，表是真源」。`projects.owner_id` **不是** RBAC 的输入——
 * 一个项目可以有 owner，但 owner 未必是成员；成员被移除后权限必须**立刻**消失。
 * 所以"谁能改角色"的判定读的是 `project_members`，
 * 而"这个项目有没有 owner"读的是同一张表的 `role='project_owner'` 计数。
 */

import type { RequestContext, Role } from "@agentvisor/tenancy";

/** 一个项目成员。 */
export interface MemberEntry {
  /** `mb_` + 26 位 ULID。 */
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  /** 用户的 OIDC `sub`（C-46：不是平台自建 ID）。 */
  readonly user_id: string;
  readonly role: Role;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 成员列表的分页结果。 */
export interface MemberPage {
  readonly items: readonly MemberEntry[];
  readonly total: number;
}

/** 成员的持久化端口。 */
export interface MemberRepository {
  /** 列出项目下的成员（分页）。 */
  list(ctx: RequestContext, projectId: string, page: number, pageSize: number): Promise<MemberPage>;

  /** 按 `user_id` 查一个成员；查不到返回 `null`。 */
  find(ctx: RequestContext, projectId: string, userId: string): Promise<MemberEntry | null>;

  /**
   * 写入或更新一个成员（`upsert`）。
   *
   * 语义与 openapi 的 `upsertMember` 一致：成员由 IdP 侧同步后直接写入，
   * **没有邀请态**——所以这里是"有则改角色、无则建一条"。
   */
  upsert(ctx: RequestContext, entry: MemberEntry): Promise<MemberEntry>;

  /**
   * 移除一个成员。
   *
   * @returns 被移除的成员 id；成员不存在时返回 `null`。
   */
  remove(ctx: RequestContext, projectId: string, userId: string): Promise<string | null>;

  /** 数项目里 `role='project_owner'` 的成员数（"最后一个 owner" 不变量的判据）。 */
  countOwners(ctx: RequestContext, projectId: string): Promise<number>;
}

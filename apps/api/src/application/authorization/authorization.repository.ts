/**
 * 授权查询端口。
 *
 * ## 为什么角色不来自 JWT 的 `roles` claim
 *
 * AS-11：**"claim 是缓存，表是真源"**。JWT 里的 `roles` 是 IdP 签发时刻的快照，
 * 成员被移除后令牌未必过期，但权限必须**立刻**消失。所以角色一律从
 * `project_members` 读（claim 只作为"这个用户属于哪些项目"的粗筛）。
 *
 * ## 为什么还要单独查项目归属
 *
 * `user` 主体查 `project_members` 时，命中与否**同时**说明了项目归属与成员关系。
 * 但 `agent_bootstrap` 主体**不走 RBAC**（RP-03），它没有任何成员关系可查——
 * 它靠的是"bootstrap key 所属租户 == 路径项目的租户"这条约束
 * （auth-security §1.2 附加校验列）。所以两条路径需要两种查询。
 */

import type { RequestContext, Role } from "@agentvisor/tenancy";

/** 授权查询端口。 */
export interface AuthorizationRepository {
  /**
   * 取用户在**本项目**内的角色集合。
   *
   * 真源是 `project_members`（AS-11）；命中 0 条意味着"不是本项目成员"。
   */
  findProjectRoles(ctx: RequestContext, userId: string): Promise<readonly Role[]>;

  /**
   * 取用户在**本租户下全部项目**里的角色集合（规则 RP-15）。
   *
   * 租户作用域端点（`POST /v1/projects` / `GET /v1/projects`）没有项目，
   * 而 RBAC 的真源是**项目级**的 `project_members`——所以只能把用户在本租户里
   * 的所有成员行并起来。
   *
   * 空数组意味着"这个用户在本租户内没有任何项目身份"。
   */
  findTenantRoles(ctx: RequestContext, userId: string): Promise<readonly Role[]>;

  /**
   * 查项目所属租户。
   *
   * 返回 `null` 表示项目不存在（或不在该租户下——RLS 会把别的租户的行藏起来，
   * 于是"跨租户访问项目"与"项目不存在"在这里是同一个结果，这是有意的：
   * 见 tenancy-isolation §4.4，归属校验必须在**查询前**做）。
   */
  findProjectTenant(ctx: RequestContext, projectId: string): Promise<string | null>;
}

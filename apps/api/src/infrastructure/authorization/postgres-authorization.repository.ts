/**
 * 授权查询的 PostgreSQL 实现。
 *
 * 契约依据：AS-11（claim 是缓存，表是真源）、C-10（所有仓储方法首参强制 `ctx`）、
 * tenancy-isolation §R-03（RLS fail-closed）。
 *
 * ## 两条查询的租户边界
 *
 * ① `findProjectRoles`：查 `project_members`，RLS 租户策略保证只能看到本租户的成员行；
 *    再用 `project_id` 收窄到目标项目。
 *
 * ② `findProjectTenant`：查 `projects` 的 `tenant_id`。
 *    这一条**不是**"信任 ctx 里的租户"，而是反过来——
 *    它问的是"**这个项目属于谁**"，用来和 `ctx.tenant_id` 比对。
 *    若项目属于别的租户，RLS 会把那一行藏起来 → 返回 `null` →
 *    上层判 `40003 TENANT_FORBIDDEN`（auth-security §2 流水线第 3 步）。
 *
 * > **ES-56**：跨租户 JOIN 必须带 `tenant_id`。这里的 JOIN 只发生在**同一个租户内**
 * > （RLS 已经保证了这一点），且两条查询都显式带上了 `tenant_id` 条件。
 *
 * > **ES-57**：不能靠"影响行数为 0"推断越权。跨租户命中与"资源不存在"
 * > 在这里是同一个结果（`null`），越权判定由**归属查询**完成，而不是行数。
 */

import type { Pool } from "pg";
import { TenantRepository } from "@agentvisor/db";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import type { AuthorizationRepository } from "../../application/authorization/authorization.repository";

export class PostgresAuthorizationRepository
  extends TenantRepository
  implements AuthorizationRepository
{
  constructor(pool: Pool) {
    super(pool);
  }

  /** 取用户在目标项目内的角色集合。 */
  async findProjectRoles(ctx: RequestContext, userId: string): Promise<readonly Role[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ role: string }>(
        `SELECT role
           FROM project_members
          WHERE tenant_id = $1
            AND project_id = $2
            AND user_id = $3`,
        [ctx.tenant_id, ctx.project_id, userId],
      );
      return result.rows.map((row) => row.role as Role);
    });
  }

  /**
   * 取用户在**本租户下全部项目**里的角色集合（规则 RP-15）。
   *
   * JOIN 两侧都带 `tenant_id`（ES-56）：`project_members.tenant_id` 与
   * `projects.tenant_id` 都与 `ctx.tenant_id` 绑定。
   *
   * `projects.deleted_at IS NULL` —— 已软删除的项目**不再**贡献角色：
   * 项目删了，它上面的成员关系也就没有意义了。
   *
   * `DISTINCT` —— 同一个人可能在多个项目里持有同一个角色，
   * 并集语义下重复的角色没有意义。
   */
  async findTenantRoles(ctx: RequestContext, userId: string): Promise<readonly Role[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ role: string }>(
        `SELECT DISTINCT pm.role
           FROM project_members pm
           JOIN projects p
             ON p.id = pm.project_id
            AND p.tenant_id = pm.tenant_id
          WHERE pm.tenant_id = $1
            AND pm.user_id = $2
            AND p.deleted_at IS NULL`,
        [ctx.tenant_id, userId],
      );
      return result.rows.map((row) => row.role as Role);
    });
  }

  /** 查项目所属租户。 */
  async findProjectTenant(ctx: RequestContext, projectId: string): Promise<string | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ tenant_id: string }>(
        `SELECT tenant_id
           FROM projects
          WHERE tenant_id = $1
            AND id = $2
            AND deleted_at IS NULL
          LIMIT 1`,
        [ctx.tenant_id, projectId],
      );
      return result.rows[0]?.tenant_id ?? null;
    });
  }
}

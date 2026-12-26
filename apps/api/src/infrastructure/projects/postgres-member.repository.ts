/**
 * 项目成员（`project_members`）的 PostgreSQL 实现。
 *
 * **强制约束**：显式 `tenant_id`（ES-56）、禁止 `SELECT *`（ES-54）、
 * 全部分语句在带租户上下文的事务里执行。
 *
 * ## 为什么"写入成员"是 upsert 而不是 insert
 *
 * openapi 的 `upsertMember` 用的是 `PUT`——语义是"把这个成员置成这个角色"，
 * 不是"创建"（`POST`）。成员由 IdP 侧同步后直接写入，**没有邀请态**，
 * 所以同一个人被同步两次必须**幂等**，而不是撞 `uq_project_members`。
 *
 * ## 为什么"最后一个 owner"的计数是**读**出来的
 *
 * `project_members` 没有"至少保留一个 owner"这样的约束（数据库表达不了
 * "集合里至少有一个满足条件的行"这种跨行约束）。所以这条不变量只能由
 * 应用层在**写之前**数一次 owner 的数量——写在同一事务里，
 * 避免两个并发请求各自看到"还有一个 owner"然后同时降级。
 */

import type { Pool } from "pg";
import { TenantRepository, toIsoString } from "@agentvisor/db";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import type {
  MemberEntry,
  MemberPage,
  MemberRepository,
} from "../../application/projects/member.repository";

/** PostgreSQL 唯一约束冲突。 */
const PG_UNIQUE_VIOLATION = "23505";

/** `project_members` 的列清单（ES-54）。 */
const MEMBER_COLUMNS = "id, tenant_id, project_id, user_id, role, created_at, updated_at";

/** 一行 `project_members` 的数据库形状。 */
interface MemberRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  readonly user_id: string;
  readonly role: string;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

/** 判断一个错误是不是唯一约束冲突。 */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === PG_UNIQUE_VIOLATION
  );
}

/** 把一行 `project_members` 映射成领域记录。 */
function toMemberEntry(row: MemberRow): MemberEntry {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    user_id: row.user_id,
    role: row.role as Role,
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  };
}

export class PostgresMemberRepository extends TenantRepository implements MemberRepository {
  constructor(pool: Pool) {
    super(pool);
  }

  async list(
    ctx: RequestContext,
    projectId: string,
    page: number,
    pageSize: number,
  ): Promise<MemberPage> {
    return this.tenantQuery(ctx, async (client) => {
      const offset = (page - 1) * pageSize;
      const rows = await client.query<MemberRow>(
        `SELECT ${MEMBER_COLUMNS}
           FROM project_members
          WHERE tenant_id = $1
            AND project_id = $2
          ORDER BY created_at ASC, id ASC
          LIMIT $3 OFFSET $4`,
        [ctx.tenant_id, projectId, pageSize, offset],
      );

      const count = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM project_members
          WHERE tenant_id = $1
            AND project_id = $2`,
        [ctx.tenant_id, projectId],
      );

      return {
        items: rows.rows.map(toMemberEntry),
        total: Number(count.rows[0]?.total ?? "0"),
      };
    });
  }

  async find(ctx: RequestContext, projectId: string, userId: string): Promise<MemberEntry | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<MemberRow>(
        `SELECT ${MEMBER_COLUMNS}
           FROM project_members
          WHERE tenant_id = $1
            AND project_id = $2
            AND user_id = $3
          LIMIT 1`,
        [ctx.tenant_id, projectId, userId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toMemberEntry(row);
    });
  }

  async upsert(ctx: RequestContext, entry: MemberEntry): Promise<MemberEntry> {
    return this.tenantQuery(ctx, async (client) => {
      try {
        const result = await client.query<MemberRow>(
          `INSERT INTO project_members
             (id, tenant_id, project_id, user_id, role, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (project_id, user_id) DO UPDATE
              SET role       = EXCLUDED.role,
                  updated_at = EXCLUDED.updated_at
        RETURNING ${MEMBER_COLUMNS}`,
          [
            entry.id,
            entry.tenant_id,
            entry.project_id,
            entry.user_id,
            entry.role,
            entry.created_at,
            entry.updated_at,
          ],
        );
        const row = result.rows[0];
        if (row === undefined) {
          throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "写入成员后读不回结果");
        }
        return toMemberEntry(row);
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new PlatformError(ERROR_CODES.CONFLICT, "成员已存在", {
            user_id: entry.user_id,
            reason: "同一项目下已存在该用户",
          });
        }
        throw error;
      }
    });
  }

  async remove(ctx: RequestContext, projectId: string, userId: string): Promise<string | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string }>(
        `DELETE FROM project_members
          WHERE tenant_id = $1
            AND project_id = $2
            AND user_id = $3
        RETURNING id`,
        [ctx.tenant_id, projectId, userId],
      );
      return result.rows[0]?.id ?? null;
    });
  }

  async countOwners(ctx: RequestContext, projectId: string): Promise<number> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM project_members
          WHERE tenant_id = $1
            AND project_id = $2
            AND role = 'project_owner'`,
        [ctx.tenant_id, projectId],
      );
      return Number(result.rows[0]?.total ?? "0");
    });
  }
}

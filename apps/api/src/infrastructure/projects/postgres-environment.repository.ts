/**
 * 环境（`environments`）的 PostgreSQL 实现 + 引用计数。
 *
 * **强制约束**：显式 `tenant_id`（ES-56）、禁止 `SELECT *`（ES-54）、
 * 全部分语句在带租户上下文的事务里执行。
 *
 * ## 为什么"设默认环境"必须与"插入环境"在同一个事务里
 *
 * 一个项目**最多一个**默认环境（`is_default`）。把默认环境的归属从 A 换到 B，
 * 天然是"两步"：先把 A 置 false，再把 B 置 true。
 *
 * 如果这两步不在一个事务里，中间态有两种：先清后插失败 → 项目**没有**默认环境；
 * 先插后清失败 → 项目**有两个**默认环境。
 * 前者会让"不指定环境的调用"落空，后者会让路由结果不确定——
 * 而路由不确定会直接破坏灰度比例的可复现性（C-112）。
 *
 * 所以 `insert` 在 `is_default=true` 时，把"清掉别人"与"插入自己"放在同一个事务。
 *
 * ## 为什么删除是物理删除
 *
 * `environments` 表**没有 `deleted_at`**——它与 `projects` 的软删除策略不同。
 * 而 `agent_deployments` / `call_records` / `orchestrations` 三处外键都**没有**
 * `ON DELETE`，所以任何一行引用都会挡住删除。应用层因此**先数引用再删**
 * （`EnvironmentReferenceCounter`）。
 */

import type { Pool } from "pg";
import { TenantRepository, toIsoString } from "@agentvisor/db";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  EnvironmentEntry,
  EnvironmentReferenceCounter,
  EnvironmentReferenceCounts,
  EnvironmentRepository,
} from "../../application/projects/environment.repository";

/** PostgreSQL 唯一约束冲突。 */
const PG_UNIQUE_VIOLATION = "23505";

/** `environments` 的列清单（ES-54）。 */
const ENVIRONMENT_COLUMNS =
  "id, tenant_id, project_id, name, display_name, is_default, config, created_at, updated_at";

/** 一行 `environments` 的数据库形状。 */
interface EnvironmentRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  readonly name: string;
  readonly display_name: string | null;
  readonly is_default: boolean;
  readonly config: Record<string, unknown> | null;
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

/** 把一行 `environments` 映射成领域记录。 */
function toEnvironmentEntry(row: EnvironmentRow): EnvironmentEntry {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    name: row.name,
    display_name: row.display_name,
    is_default: row.is_default,
    config: row.config ?? {},
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  };
}

export class PostgresEnvironmentRepository
  extends TenantRepository
  implements EnvironmentRepository
{
  constructor(pool: Pool) {
    super(pool);
  }

  async list(ctx: RequestContext, projectId: string): Promise<readonly EnvironmentEntry[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<EnvironmentRow>(
        `SELECT ${ENVIRONMENT_COLUMNS}
           FROM environments
          WHERE tenant_id = $1
            AND project_id = $2
          ORDER BY is_default DESC, created_at ASC, id ASC`,
        [ctx.tenant_id, projectId],
      );
      return result.rows.map(toEnvironmentEntry);
    });
  }

  async find(ctx: RequestContext, environmentId: string): Promise<EnvironmentEntry | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<EnvironmentRow>(
        `SELECT ${ENVIRONMENT_COLUMNS}
           FROM environments
          WHERE tenant_id = $1
            AND id = $2
          LIMIT 1`,
        [ctx.tenant_id, environmentId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toEnvironmentEntry(row);
    });
  }

  async findByName(
    ctx: RequestContext,
    projectId: string,
    name: string,
  ): Promise<EnvironmentEntry | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<EnvironmentRow>(
        `SELECT ${ENVIRONMENT_COLUMNS}
           FROM environments
          WHERE tenant_id = $1
            AND project_id = $2
            AND name = $3
          LIMIT 1`,
        [ctx.tenant_id, projectId, name],
      );
      const row = result.rows[0];
      return row === undefined ? null : toEnvironmentEntry(row);
    });
  }

  /**
   * 写入环境；`is_default=true` 时**顺带**把项目下其它环境让位。
   *
   * 让位与插入在**同一个事务**里（见文件头）。
   */
  async insert(ctx: RequestContext, entry: EnvironmentEntry): Promise<void> {
    try {
      await this.tenantQuery(ctx, async (client) => {
        if (entry.is_default) {
          await client.query(
            `UPDATE environments
                SET is_default = false,
                    updated_at = now()
              WHERE tenant_id = $1
                AND project_id = $2
                AND id <> $3
                AND is_default = true`,
            [ctx.tenant_id, entry.project_id, entry.id],
          );
        }
        await client.query(
          `INSERT INTO environments
             (id, tenant_id, project_id, name, display_name, is_default, config,
              created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
          [
            entry.id,
            entry.tenant_id,
            entry.project_id,
            entry.name,
            entry.display_name,
            entry.is_default,
            JSON.stringify(entry.config),
            entry.created_at,
            entry.updated_at,
          ],
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new PlatformError(ERROR_CODES.CONFLICT, "环境名已存在", {
          field: "name",
          reason: "同一项目下已存在同名环境",
        });
      }
      throw error;
    }
  }

  async update(
    ctx: RequestContext,
    environmentId: string,
    patch: { readonly display_name?: string | null; readonly config?: Record<string, unknown> },
  ): Promise<EnvironmentEntry | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<EnvironmentRow>(
        `UPDATE environments
            SET display_name = COALESCE($3, display_name),
                config      = COALESCE($4::jsonb, config),
                updated_at  = now()
          WHERE tenant_id = $1
            AND id = $2
        RETURNING ${ENVIRONMENT_COLUMNS}`,
        [
          ctx.tenant_id,
          environmentId,
          patch.display_name ?? null,
          patch.config === undefined ? null : JSON.stringify(patch.config),
        ],
      );
      const row = result.rows[0];
      return row === undefined ? null : toEnvironmentEntry(row);
    });
  }

  async delete(ctx: RequestContext, environmentId: string): Promise<string | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string }>(
        `DELETE FROM environments
          WHERE tenant_id = $1
            AND id = $2
        RETURNING id`,
        [ctx.tenant_id, environmentId],
      );
      return result.rows[0]?.id ?? null;
    });
  }
}

/**
 * 环境引用计数。
 *
 * ## 为什么数的是**全部**行，而不是"没被删掉的行"
 *
 * 外键约束**不看**业务状态——`agent_deployments.status='deleted'` 的那一行
 * 依然引用着 `environments.id`，删除照样被数据库拒掉。
 *
 * 所以 `deployments` 数的是**全部**引用行；而 `enabled_deployments` 额外按
 * `status='enabled'` 过滤——那是契约点名要拒的那一种（`20012`）。
 */
export class PostgresEnvironmentReferenceCounter
  extends TenantRepository
  implements EnvironmentReferenceCounter
{
  constructor(pool: Pool) {
    super(pool);
  }

  async count(ctx: RequestContext, environmentId: string): Promise<EnvironmentReferenceCounts> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{
        deployments: string;
        enabled_deployments: string;
        call_records: string;
        orchestrations: string;
      }>(
        `SELECT
           (SELECT count(*) FROM agent_deployments
             WHERE tenant_id = $1 AND environment_id = $2) AS deployments,
           (SELECT count(*) FROM agent_deployments
             WHERE tenant_id = $1 AND environment_id = $2 AND status = 'enabled')
             AS enabled_deployments,
           (SELECT count(*) FROM call_records
             WHERE tenant_id = $1 AND environment_id = $2) AS call_records,
           (SELECT count(*) FROM orchestrations
             WHERE tenant_id = $1 AND environment_id = $2) AS orchestrations`,
        [ctx.tenant_id, environmentId],
      );

      const row = result.rows[0];
      return {
        deployments: Number(row?.deployments ?? "0"),
        enabled_deployments: Number(row?.enabled_deployments ?? "0"),
        call_records: Number(row?.call_records ?? "0"),
        orchestrations: Number(row?.orchestrations ?? "0"),
      };
    });
  }
}

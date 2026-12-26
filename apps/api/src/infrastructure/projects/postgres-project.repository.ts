/**
 * 项目（`projects`）的 PostgreSQL 实现 + 平台设置读取 + 项目开荒落库。
 *
 * **强制约束**（与其它仓储一致）：
 *   ① 每条 SQL 都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）——列清单是一份显式的常量；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行；
 *   ④ 唯一约束冲突必须翻译成平台错误码（`10005 CONFLICT`），**不得**把
 *      PostgreSQL 的 `23505` 原样抛给接口层。
 *
 * ## 为什么 `projects` 的软删除要用 `deleted_at` 而不是只改 `status`
 *
 * `projects.status` 的 CHECK 允许 `'deleted'`，但**列表查询**要过滤的是
 * "已删除的项目"——`status='deleted'` 与 `deleted_at IS NOT NULL` 等价，
 * 两条都写上是为了让"软删除"这件事在数据上有**一个明确的时间点**
 * （`deleted_at`），而不是只能靠 `status` 反推。
 *
 * ## 为什么 `platform_settings` 不带 `tenant_id` 条件
 *
 * `platform_settings` 是**平台级**表（DDL 注释：不属于租户数据），
 * 而且**没有**被纳入 RLS 策略清单——它本来就不是租户数据。
 * 按 `key` 查即可；带 `tenant_id` 反而是把它误当成租户数据。
 */

import type { Pool, PoolClient } from "pg";
import { TenantRepository, toIsoString } from "@agentvisor/db";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { ProjectStatus } from "../../domain/projects/project";
import type {
  PlatformSettingsReader,
  ProjectEntry,
  ProjectPage,
  ProjectPatch,
  ProjectRepository,
} from "../../application/projects/project.repository";
import type {
  ProjectProvisioner,
  ProjectProvisioning,
} from "../../application/projects/provisioning";

/** PostgreSQL 唯一约束冲突。 */
const PG_UNIQUE_VIOLATION = "23505";

/** `projects` 的列清单（ES-54：显式列出，不写 `SELECT *`）。 */
const PROJECT_COLUMNS =
  "id, tenant_id, name, display_name, description, owner_id, status, settings, created_at, updated_at";

/** 一行 `projects` 的数据库形状。 */
interface ProjectRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly name: string;
  readonly display_name: string | null;
  readonly description: string | null;
  readonly owner_id: string;
  readonly status: string;
  /** JSONB——驱动返回已解析的对象。 */
  readonly settings: Record<string, unknown> | null;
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

/** 把一行 `projects` 映射成领域记录。 */
function toProjectEntry(row: ProjectRow): ProjectEntry {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    name: row.name,
    display_name: row.display_name,
    description: row.description,
    owner_id: row.owner_id,
    status: row.status as ProjectStatus,
    settings: row.settings ?? {},
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  };
}

export class PostgresProjectRepository extends TenantRepository implements ProjectRepository {
  constructor(pool: Pool) {
    super(pool);
  }

  /**
   * 列出**当前用户作为成员**的项目。
   *
   * 数据范围来自 `project_members`（RBAC 的真源，AS-11）——
   * 不是"本租户的全部项目"。JOIN 两侧都带 `tenant_id`（ES-56）。
   */
  async list(
    ctx: RequestContext,
    userId: string,
    page: number,
    pageSize: number,
  ): Promise<ProjectPage> {
    return this.tenantQuery(ctx, async (client) => {
      const offset = (page - 1) * pageSize;
      const rows = await client.query<ProjectRow>(
        `SELECT p.id, p.tenant_id, p.name, p.display_name, p.description,
                p.owner_id, p.status, p.settings, p.created_at, p.updated_at
           FROM projects p
           JOIN project_members pm
             ON pm.project_id = p.id
            AND pm.tenant_id = p.tenant_id
            AND pm.user_id = $2
          WHERE p.tenant_id = $1
            AND p.deleted_at IS NULL
          ORDER BY p.created_at DESC, p.id DESC
          LIMIT $3 OFFSET $4`,
        [ctx.tenant_id, userId, pageSize, offset],
      );

      const count = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM projects p
           JOIN project_members pm
             ON pm.project_id = p.id
            AND pm.tenant_id = p.tenant_id
            AND pm.user_id = $2
          WHERE p.tenant_id = $1
            AND p.deleted_at IS NULL`,
        [ctx.tenant_id, userId],
      );

      return {
        items: rows.rows.map(toProjectEntry),
        total: Number(count.rows[0]?.total ?? "0"),
      };
    });
  }

  async find(ctx: RequestContext, projectId: string): Promise<ProjectEntry | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<ProjectRow>(
        `SELECT ${PROJECT_COLUMNS}
           FROM projects
          WHERE tenant_id = $1
            AND id = $2
            AND deleted_at IS NULL
          LIMIT 1`,
        [ctx.tenant_id, projectId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toProjectEntry(row);
    });
  }

  /**
   * 打补丁式更新。
   *
   * 用 `COALESCE(…, 原值)` 表达"缺省的字段保留原值"（PATCH 语义）：
   * 参数传 `NULL` 就等于"没改这个字段"。
   */
  async update(
    ctx: RequestContext,
    projectId: string,
    patch: ProjectPatch,
  ): Promise<ProjectEntry | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<ProjectRow>(
        `UPDATE projects
            SET display_name = COALESCE($3, display_name),
                description  = COALESCE($4, description),
                settings    = COALESCE($5::jsonb, settings),
                updated_at  = now()
          WHERE tenant_id = $1
            AND id = $2
            AND deleted_at IS NULL
        RETURNING ${PROJECT_COLUMNS}`,
        [
          ctx.tenant_id,
          projectId,
          patch.display_name ?? null,
          patch.description ?? null,
          patch.settings === undefined ? null : JSON.stringify(patch.settings),
        ],
      );
      const row = result.rows[0];
      return row === undefined ? null : toProjectEntry(row);
    });
  }

  /** 软删除：`status='deleted'` + `deleted_at=now()`。 */
  async softDelete(ctx: RequestContext, projectId: string): Promise<string | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string }>(
        `UPDATE projects
            SET status     = 'deleted',
                deleted_at = now(),
                updated_at = now()
          WHERE tenant_id = $1
            AND id = $2
            AND deleted_at IS NULL
        RETURNING id`,
        [ctx.tenant_id, projectId],
      );
      return result.rows[0]?.id ?? null;
    });
  }

  /** 本租户下**未被软删除**的项目数（租户自举判定用，RP-15）。 */
  async countTenantProjects(ctx: RequestContext): Promise<number> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM projects
          WHERE tenant_id = $1
            AND deleted_at IS NULL`,
        [ctx.tenant_id],
      );
      return Number(result.rows[0]?.total ?? "0");
    });
  }
}

/**
 * 平台设置的 PostgreSQL 实现。
 *
 * `platform_settings` 是**平台级**表（无 `tenant_id`、不在 RLS 清单里），
 * 存的是"平台默认告警规则"这类**所有租户共享**的种子。
 */
export class PostgresPlatformSettingsReader
  extends TenantRepository
  implements PlatformSettingsReader
{
  constructor(pool: Pool) {
    super(pool);
  }

  async readJson(ctx: RequestContext, key: string): Promise<unknown> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ value: unknown }>(
        `SELECT value
           FROM platform_settings
          WHERE key = $1
          LIMIT 1`,
        [key],
      );
      const row = result.rows[0];
      return row === undefined ? null : row.value;
    });
  }
}

/**
 * 项目开荒的 PostgreSQL 实现——**四张表一个事务**。
 *
 * ## 为什么必须是一个事务
 *
 * 一次 `createProject` 要写 `projects` / `environments` / `project_members` /
 * `alert_rules` 四张表。分四次事务写，中途失败会留下一个**没有成员的空项目**——
 * 而 RBAC 的真源是 `project_members`（AS-11），那个项目从此谁也管不了，
 * 只能手工进数据库收拾。
 *
 * ## 唯一冲突的翻译
 *
 * `uq_projects_tenant_name`（租户内项目名唯一，**大小写不敏感**）与
 * `uq_environments_project_name`（项目内环境名唯一）撞车时，
 * PostgreSQL 抛 `23505`。这里翻译成 `10005 CONFLICT`（HTTP 409）——
 * 否则调用方拿到的是 `50001`，完全看不出是"名字重了"。
 */
export class PostgresProjectProvisioner extends TenantRepository implements ProjectProvisioner {
  constructor(pool: Pool) {
    super(pool);
  }

  async provision(ctx: RequestContext, payload: ProjectProvisioning): Promise<void> {
    try {
      await this.tenantQuery(ctx, async (client) => {
        await insertProject(client, payload);
        for (const environment of payload.environments) {
          await insertEnvironment(client, ctx, payload, environment);
        }
        await insertOwnerMember(client, ctx, payload);
        for (const rule of payload.alert_rules) {
          await insertAlertRule(client, ctx, payload, rule);
        }
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new PlatformError(ERROR_CODES.CONFLICT, "项目名已存在", {
          field: "name",
          reason: "同一租户下已存在同名项目（名称比较不区分大小写）",
        });
      }
      throw error;
    }
  }
}

/** 写 `projects`。 */
async function insertProject(client: PoolClient, payload: ProjectProvisioning): Promise<void> {
  const project = payload.project;
  await client.query(
    `INSERT INTO projects
       (id, tenant_id, name, display_name, description, owner_id, status, settings,
        created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)`,
    [
      project.id,
      project.tenant_id,
      project.name,
      project.display_name,
      project.description,
      project.owner_id,
      project.status,
      JSON.stringify(project.settings),
      project.created_at,
      project.updated_at,
    ],
  );
}

/** 写一条内置环境。 */
async function insertEnvironment(
  client: PoolClient,
  ctx: RequestContext,
  payload: ProjectProvisioning,
  environment: ProjectProvisioning["environments"][number],
): Promise<void> {
  await client.query(
    `INSERT INTO environments
       (id, tenant_id, project_id, name, display_name, is_default, config,
        created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now(), now())`,
    [
      environment.id,
      ctx.tenant_id,
      // 环境挂在**刚建的项目**上——租户作用域端点的 `ctx.project_id` 恒为空串，
      // 所以这里用 payload 里的项目 id，而不是 ctx。
      payload.project.id,
      environment.name,
      environment.display_name,
      environment.is_default,
      JSON.stringify(environment.config),
    ],
  );
}

/** 写创建者的成员行（RBAC 的真源，AS-11）。 */
async function insertOwnerMember(
  client: PoolClient,
  ctx: RequestContext,
  payload: ProjectProvisioning,
): Promise<void> {
  await client.query(
    `INSERT INTO project_members
       (id, tenant_id, project_id, user_id, role, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, now(), now())`,
    [
      payload.owner.id,
      ctx.tenant_id,
      payload.project.id,
      payload.owner.user_id,
      payload.owner.role,
    ],
  );
}

/** 写一条默认告警规则（R-27：`target_type='agent'` + `target_id=NULL`）。 */
async function insertAlertRule(
  client: PoolClient,
  ctx: RequestContext,
  payload: ProjectProvisioning,
  rule: ProjectProvisioning["alert_rules"][number],
): Promise<void> {
  await client.query(
    `INSERT INTO alert_rules
       (id, tenant_id, project_id, name, target_type, target_id, metric, operator,
        threshold, window_sec, severity, channels, expr, enabled, created_by,
        created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, $8, $9, $10, $11::jsonb, $12, true, $13,
             now(), now())`,
    [
      rule.id,
      ctx.tenant_id,
      // 规则挂在**刚建的项目**上——租户作用域端点的 `ctx.project_id` 恒为空串，
      // 所以这里用 payload 里的项目 id，而不是 ctx。
      payload.project.id,
      rule.name,
      rule.target_type,
      rule.metric,
      rule.operator,
      rule.threshold,
      rule.window_sec,
      rule.severity,
      JSON.stringify(rule.channels),
      rule.expr,
      rule.created_by,
    ],
  );
}

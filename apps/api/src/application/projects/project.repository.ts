/**
 * 项目（`projects`）的**持久化端口**（Port）与视图模型。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `projects` 表（列集、CHECK 约束、
 *     `uq_projects_tenant_name` 唯一键、`deleted_at` 软删除标记）；
 *   - `docs/contracts/openapi.yaml` 的 `Project` / `ProjectCreate` / `ProjectUpdate`；
 *   - `docs/security/roles-permissions.md` §3 第 1 ~ 5 行（权限点与数据范围）。
 *
 * ## 强制约束（与其它仓储一致）
 *
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 租户边界只来自 `ctx`——`ProjectEntry.tenant_id` 是**回显**，
 *      不是可写入的输入（C-10）。
 *
 * ## 软删除而不是物理删除
 *
 * `projects` 有 `deleted_at` 列，且 `status` 的 CHECK 允许 `'deleted'`——
 * 所以"删除项目"是**软删除**（`status='deleted'` + `deleted_at=now()`）。
 * 物理删除会让 `agent_deployments` / `call_records` / `orchestrations`
 * 这些挂在项目上的历史数据**级联消失**，而调用记录是排障与计费的依据。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { ProjectStatus } from "../../domain/projects/project";

/**
 * 项目仓储端口的**注入令牌**。
 *
 * `ProjectRepository` 是 `interface`——TypeScript 在编译期把它擦除，
 * `design:paramtypes` 反射元数据里只剩 `Object`，NestJS 拿它当令牌会失败
 * （"can't resolve dependencies"）。所以给一个显式的字符串令牌。
 */
export const PROJECT_REPOSITORY = "AGENTVISOR_PROJECT_REPOSITORY";

/** 一个项目。 */
export interface ProjectEntry {
  /** `prj_` + 26 位 ULID。 */
  readonly id: string;
  readonly tenant_id: string;
  /** 机器名（小写、租户内唯一）。 */
  readonly name: string;
  readonly display_name: string | null;
  readonly description: string | null;
  /** 所有者（OIDC `sub`）。**不是** RBAC 的输入（AS-11：表才是真源）。 */
  readonly owner_id: string;
  readonly status: ProjectStatus;
  /** 项目级设置（JSONB）。 */
  readonly settings: Record<string, unknown>;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 项目列表的分页结果。 */
export interface ProjectPage {
  readonly items: readonly ProjectEntry[];
  readonly total: number;
}

/** 项目字段补丁（`PATCH /v1/projects/{project_id}`）。 */
export interface ProjectPatch {
  readonly display_name?: string | null;
  readonly description?: string | null;
  readonly settings?: Record<string, unknown>;
}

/** 项目的持久化端口。 */
export interface ProjectRepository {
  /**
   * 列出**当前用户作为成员**的项目（分页）。
   *
   * 数据范围来自 `project_members`——不是"本租户的全部项目"。
   * `userId` 是唯一的入参口径：调用方不能自己传项目 id 列表。
   */
  list(ctx: RequestContext, userId: string, page: number, pageSize: number): Promise<ProjectPage>;

  /** 按 id 查一个项目；本租户视野里查不到（含已软删除）返回 `null`。 */
  find(ctx: RequestContext, projectId: string): Promise<ProjectEntry | null>;

  /**
   * 打补丁式更新一个项目（`UPDATE … RETURNING`）。
   *
   * 项目不存在（或不在本租户视野里）时返回 `null`——
   * 用例层据此回 `10004`，而不是"更新了 0 行却当成成功"（ES-57）。
   */
  update(ctx: RequestContext, projectId: string, patch: ProjectPatch): Promise<ProjectEntry | null>;

  /**
   * 软删除一个项目。
   *
   * @returns 被软删除的项目 id；项目不存在时返回 `null`。
   */
  softDelete(ctx: RequestContext, projectId: string): Promise<string | null>;

  /**
   * 数本租户下**未被软删除**的项目数。
   *
   * 只为**租户自举**判定服务（规则 RP-15）：本租户一个项目都没有时，
   * 首个项目允许由任意已认证的 `user` 主体创建（创建者成为它的 owner）。
   * 租户里已经有项目之后，就回到常规 RBAC 判定。
   */
  countTenantProjects(ctx: RequestContext): Promise<number>;
}

/**
 * 平台设置的读取端口。
 *
 * 只读 `platform_settings` 这张**平台级**表——它不在 RLS 的表清单里，
 * 但仍按租户隔离的读法走（`tenant_id` 取自 `ctx`）。
 */
export interface PlatformSettingsReader {
  /**
   * 读一个平台设置键的 JSON 值。
   *
   * 键不存在或值不是合法 JSON 时返回 `null`——调用方据此走"没有默认值"的分支，
   * 而不是让一个坏种子把项目创建整体拖垮。
   */
  readJson(ctx: RequestContext, key: string): Promise<unknown>;
}

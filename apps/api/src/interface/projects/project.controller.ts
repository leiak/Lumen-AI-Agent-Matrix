/**
 * 项目端点（接口层）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `createProject` / `listProjects` /
 *     `getProject` / `updateProject` / `deleteProject` 与
 *     `Project` / `ProjectCreate` / `ProjectUpdate`；
 *   - `docs/contracts/api-index.md` §4 第 1 ~ 5 行（权限点、认证主体、分页）；
 *   - `docs/security/roles-permissions.md` §3 第 1 ~ 5 行与 **RP-15**
 *     （租户作用域端点的授权）。
 *
 * ## 端点契约速览
 *
 * | operationId     | 路径                        | 权限点          | 路径类别  |
 * | --------------- | --------------------------- | --------------- | --------- |
 * | `createProject` | `POST   /v1/projects`        | `project:create` | 租户作用域 |
 * | `listProjects`  | `GET    /v1/projects`        | `project:read`   | 租户作用域 |
 * | `getProject`    | `GET    /v1/projects/{project_id}`    | `project:read`   | A 类 |
 * | `updateProject` | `PATCH  /v1/projects/{project_id}`    | `project:update` | A 类 |
 * | `deleteProject` | `DELETE /v1/projects/{project_id}`    | `project:delete` | A 类 |
 *
 * ## 为什么前两个端点要用 `TenantScopeGuard`
 *
 * `POST /v1/projects` 与 `GET /v1/projects` 的路径里**没有** `project_id`，
 * 而 RBAC 的真源（`project_members`）是**项目级**的表。
 * 所以它们的角色集合取自"本租户下全部项目的成员行并集"（RP-15 ③），
 * 权限判定也由 `TenantScopeGuard` 承担——它比 `PermissionGuard` 多一条
 * **租户自举**的例外（RP-15 ④）。
 *
 * 其余三个端点自带 `project_id`，走常规的 `PermissionGuard`。
 *
 * ## 数据范围
 *
 * `listProjects` 只返回**当前用户作为成员**的项目（api-index §4 第 2 行）。
 * 这条约束落在仓储层（`project_members` JOIN），不在接口层——
 * 接口层没有能力也没有理由知道"用户是不是成员"。
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  CreateProjectUseCase,
  DeleteProjectUseCase,
  GetProjectUseCase,
  ListProjectsUseCase,
  UpdateProjectUseCase,
  type CreateProjectInput,
  type DeleteProjectResult,
  type ListProjectsResult,
  type ProjectView,
} from "../../application/projects/project.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";
import { parsePositiveInt, rejectUnknownKeys } from "../http/query";
import { TenantScope } from "../http/tenant-scope";
import { TenantScopeGuard } from "../http/tenant-scope.guard";
import { optionalObject, optionalText, requireObjectBody, requireText } from "./payload";

/** 分页默认值与上限（C-17）。 */
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 200;

/** 项目列表允许的查询参数（其余一律拒）。 */
const LIST_QUERY_KEYS: readonly string[] = ["page", "page_size"];

/** `display_name` 的长度上限（openapi `ProjectCreate.display_name`）。 */
const DISPLAY_NAME_MAX_LENGTH = 128;

/** `description` 的长度上限（openapi `ProjectCreate.description`）。 */
const DESCRIPTION_MAX_LENGTH = 1024;

/** 创建项目的请求体允许的字段。 */
const CREATE_BODY_KEYS: readonly string[] = ["name", "display_name", "description"];

/** 更新项目的请求体允许的字段。 */
const UPDATE_BODY_KEYS: readonly string[] = ["display_name", "description", "settings"];

@Controller("v1/projects")
export class ProjectController {
  constructor(
    private readonly createUseCase: CreateProjectUseCase,
    private readonly listUseCase: ListProjectsUseCase,
    private readonly getUseCase: GetProjectUseCase,
    private readonly updateUseCase: UpdateProjectUseCase,
    private readonly deleteUseCase: DeleteProjectUseCase,
  ) {}

  /**
   * 创建项目。
   *
   * **租户作用域**端点：路径里没有 `project_id`，`ctx.project_id` 恒为空串
   * （RP-15 ②）。创建者自动成为新项目的 `project_owner`——所以**必须**
   * 在创建时写入成员行，否则新项目谁也管不了（AS-11：表才是真源）。
   */
  @Post()
  @UseGuards(AuthGuard, TenantScopeGuard)
  @AllowPrincipalTypes("user")
  @TenantScope()
  @RequirePermission("project:create")
  async create(
    @Ctx() ctx: RequestContext,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<ProjectView>> {
    rejectUnknownKeys(query, [], "未知查询参数");
    const record = requireObjectBody(body);
    rejectUnknownKeys(record, CREATE_BODY_KEYS, "未知请求体字段");

    const displayName = optionalText(record, "display_name", DISPLAY_NAME_MAX_LENGTH);
    const description = optionalText(record, "description", DESCRIPTION_MAX_LENGTH);

    const input: CreateProjectInput = {
      name: requireText(record, "name", 64),
      ...(displayName === undefined ? {} : { display_name: displayName }),
      ...(description === undefined ? {} : { description }),
    };

    const result = await this.createUseCase.execute(input, ctx);
    return successEnvelope<ProjectView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /**
   * 项目列表。
   *
   * 只返回**当前用户作为成员**的项目——租户里的别人的项目不会出现在这里。
   */
  @Get()
  @UseGuards(AuthGuard, TenantScopeGuard)
  @AllowPrincipalTypes("user")
  @TenantScope()
  @RequirePermission("project:read")
  async list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<ListProjectsResult>> {
    rejectUnknownKeys(query, LIST_QUERY_KEYS, "未知查询参数");

    const page = parsePositiveInt(query["page"], "page", DEFAULT_PAGE);
    const pageSize = parsePositiveInt(
      query["page_size"],
      "page_size",
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE,
    );

    const result = await this.listUseCase.execute({ page, page_size: pageSize }, ctx);
    return successEnvelope<ListProjectsResult>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /** 项目详情。 */
  @Get(":project_id")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("project:read")
  async get(
    @Ctx() ctx: RequestContext,
    @Param("project_id") projectId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<ProjectView>> {
    rejectUnknownKeys(query, [], "未知查询参数");

    const result = await this.getUseCase.execute({ project_id: projectId }, ctx);
    return successEnvelope<ProjectView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /** 更新项目（PATCH 语义：缺省的字段保留原值）。 */
  @Patch(":project_id")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("project:update")
  async update(
    @Ctx() ctx: RequestContext,
    @Param("project_id") projectId: string,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<ProjectView>> {
    rejectUnknownKeys(query, [], "未知查询参数");
    const record = requireObjectBody(body);
    rejectUnknownKeys(record, UPDATE_BODY_KEYS, "未知请求体字段");

    const displayName = optionalText(record, "display_name", DISPLAY_NAME_MAX_LENGTH);
    const description = optionalText(record, "description", DESCRIPTION_MAX_LENGTH);
    const settings = optionalObject(record, "settings");

    const result = await this.updateUseCase.execute(
      {
        project_id: projectId,
        ...(displayName === undefined ? {} : { display_name: displayName }),
        ...(description === undefined ? {} : { description }),
        ...(settings === undefined ? {} : { settings }),
      },
      ctx,
    );
    return successEnvelope<ProjectView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /**
   * 删除项目（**软删除**）。
   *
   * 软删除不级联：挂在项目上的调用记录 / 部署 / 编排是**排障与计费的依据**，
   * 不能因为项目被删就一起消失（`projects.deleted_at` 就是为此存在的）。
   */
  @Delete(":project_id")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("project:delete")
  async remove(
    @Ctx() ctx: RequestContext,
    @Param("project_id") projectId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<DeleteProjectResult>> {
    rejectUnknownKeys(query, [], "未知查询参数");

    const result = await this.deleteUseCase.execute({ project_id: projectId }, ctx);
    return successEnvelope<DeleteProjectResult>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }
}

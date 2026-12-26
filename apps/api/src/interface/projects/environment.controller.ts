/**
 * 环境端点（接口层）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `listEnvironments` / `createEnvironment` /
 *     `updateEnvironment` / `deleteEnvironment` 与 `Environment` / `EnvironmentCreate`；
 *   - `docs/contracts/api-index.md` §4 第 6 ~ 9 行（权限点、认证主体）；
 *   - `docs/security/roles-permissions.md` §3 第 6 ~ 9 行（`env:*` 权限点）。
 *
 * ## 端点契约速览
 *
 * | operationId         | 路径                                                     | 权限点      |
 * | ------------------- | -------------------------------------------------------- | ----------- |
 * | `listEnvironments`  | `GET    /v1/projects/{project_id}/environments`            | `env:read`   |
 * | `createEnvironment` | `POST   /v1/projects/{project_id}/environments`            | `env:create` |
 * | `updateEnvironment` | `PATCH  /v1/projects/{project_id}/environments/{env_id}`  | `env:update` |
 * | `deleteEnvironment` | `DELETE /v1/projects/{project_id}/environments/{env_id}`  | `env:delete` |
 *
 * 四个端点都是 **A 类**路径（自带 `project_id`），不需要反查归属项目。
 *
 * ## 删除为什么可能返回 `20012`
 *
 * `environments` 是**物理删除**（表里没有 `deleted_at`），而
 * `agent_deployments` / `call_records` / `orchestrations` 三处外键都**没有**
 * `ON DELETE`——只要还有引用，数据库就会拒掉这次删除。
 *
 * 应用层**先数**再删，把"为什么不能删"写进 `20012` 的 details，
 * 而不是让外键违例冒成调用方看不懂的 `50001`。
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
  CreateEnvironmentUseCase,
  DeleteEnvironmentUseCase,
  ListEnvironmentsUseCase,
  UpdateEnvironmentUseCase,
  type CreateEnvironmentInput,
  type DeleteEnvironmentResult,
  type EnvironmentView,
} from "../../application/projects/environment.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";
import { rejectUnknownKeys } from "../http/query";
import {
  optionalBoolean,
  optionalObject,
  optionalText,
  requireObjectBody,
  requireText,
} from "./payload";

/** `display_name` 的长度上限（openapi `EnvironmentCreate.display_name`）。 */
const DISPLAY_NAME_MAX_LENGTH = 128;

/** 创建环境的请求体允许的字段（openapi `EnvironmentCreate`）。 */
const CREATE_BODY_KEYS: readonly string[] = ["name", "display_name", "is_default"];

/** 更新环境的请求体允许的字段（openapi `updateEnvironment` 的内联 schema）。 */
const UPDATE_BODY_KEYS: readonly string[] = ["display_name", "config"];

/** 环境列表的 `data`。 */
export interface EnvironmentListPayload {
  readonly items: readonly EnvironmentView[];
}

@Controller("v1/projects/:project_id/environments")
export class EnvironmentController {
  constructor(
    private readonly listUseCase: ListEnvironmentsUseCase,
    private readonly createUseCase: CreateEnvironmentUseCase,
    private readonly updateUseCase: UpdateEnvironmentUseCase,
    private readonly deleteUseCase: DeleteEnvironmentUseCase,
  ) {}

  /** 环境列表（**不分页**——项目下的环境数量是有界的）。 */
  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("env:read")
  async list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<EnvironmentListPayload>> {
    rejectUnknownKeys(query, [], "未知查询参数");

    const items = await this.listUseCase.execute(ctx);
    return successEnvelope<EnvironmentListPayload>(
      { items },
      {
        trace_id: ctx.trace_id,
        request_id: ctx.request_id,
      },
    );
  }

  /**
   * 创建环境。
   *
   * `is_default` 的切换是**原子的**：新建默认环境时，同一个事务里先把项目下
   * 其它环境的 `is_default` 清掉——否则项目里会同时出现两个默认环境，
   * 而"默认环境"本来就是单数概念。
   */
  @Post()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("env:create")
  async create(
    @Ctx() ctx: RequestContext,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<EnvironmentView>> {
    rejectUnknownKeys(query, [], "未知查询参数");
    const record = requireObjectBody(body);
    rejectUnknownKeys(record, CREATE_BODY_KEYS, "未知请求体字段");

    const displayName = optionalText(record, "display_name", DISPLAY_NAME_MAX_LENGTH);
    const isDefault = optionalBoolean(record, "is_default");

    const input: CreateEnvironmentInput = {
      name: requireText(record, "name", 32),
      ...(displayName === undefined ? {} : { display_name: displayName }),
      ...(isDefault === undefined ? {} : { is_default: isDefault }),
    };

    const result = await this.createUseCase.execute(input, ctx);
    return successEnvelope<EnvironmentView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /** 更新环境（PATCH 语义：缺省的字段保留原值）。 */
  @Patch(":env_id")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("env:update")
  async update(
    @Ctx() ctx: RequestContext,
    @Param("env_id") environmentId: string,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<EnvironmentView>> {
    rejectUnknownKeys(query, [], "未知查询参数");
    const record = requireObjectBody(body);
    rejectUnknownKeys(record, UPDATE_BODY_KEYS, "未知请求体字段");

    const displayName = optionalText(record, "display_name", DISPLAY_NAME_MAX_LENGTH);
    const config = optionalObject(record, "config");

    const result = await this.updateUseCase.execute(
      {
        environment_id: environmentId,
        ...(displayName === undefined ? {} : { display_name: displayName }),
        ...(config === undefined ? {} : { config }),
      },
      ctx,
    );
    return successEnvelope<EnvironmentView>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /**
   * 删除环境（**物理删除**）。
   *
   * 环境仍被部署 / 调用记录 / 编排引用时 → `20012 DEPLOYMENT_STATE_INVALID`，
   * details 带 `current_state` / `attempted_action` / `allowed_actions`。
   */
  @Delete(":env_id")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("env:delete")
  async remove(
    @Ctx() ctx: RequestContext,
    @Param("env_id") environmentId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<DeleteEnvironmentResult>> {
    rejectUnknownKeys(query, [], "未知查询参数");

    const result = await this.deleteUseCase.execute({ environment_id: environmentId }, ctx);
    return successEnvelope<DeleteEnvironmentResult>(result, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }
}

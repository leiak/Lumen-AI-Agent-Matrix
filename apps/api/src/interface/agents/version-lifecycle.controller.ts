/**
 * 版本生命周期端点。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `listAgentVersions` /
 * `getAgentVersion` / `deprecateAgentVersion`、
 * `docs/contracts/api-index.md` §8（端点矩阵第 19/21/22 行）、
 * `docs/contracts/version-compat.md` §6（版本状态机）。
 *
 * ## 端点契约速览
 *
 * | operationId             | 路径                                            | 权限点                 |
 * | ----------------------- | ----------------------------------------------- | ---------------------- |
 * | `listAgentVersions`     | `GET    /v1/projects/{project_id}/agents/{agent_id}/versions` | `agent:version_read`     |
 * | `getAgentVersion`       | `GET    /v1/projects/{project_id}/agents/{agent_id}/versions/{version_id}` | `agent:version_read`     |
 * | `deprecateAgentVersion` | `POST   /v1/projects/{project_id}/agents/{agent_id}/versions/{version_id}/deprecate` | `agent:version_deprecate` |
 *
 * 三个端点都只接受 `user` 主体（api-index §8 矩阵的"认证主体"列）。
 *
 * ## 入参校验必须在 Controller 层（CT-31）
 *
 * `page` / `page_size` 的范围约束写在 OpenAPI 里，但 OpenAPI 不会替服务端
 * 校验——把越界值放进去，SQL 就会算出负数 OFFSET（PostgreSQL 直接报错），
 * 或者静默返回空列表。契约说的是一回事、代码做的是另一回事时，
 * 错误会一路沉到运行期。所以这里**在进入用例之前**就拦下来，
 * 统一用 `10001 INVALID_PARAM` + `details.field`。
 *
 * ## 版本详情为什么带 `manifest`
 *
 * `agent_versions.manifest` 是能力的**唯一真源**（C-49），`capabilities` 表
 * 只是同事务重建的派生索引。控制台的"版本详情 Tab"需要同时展示两者，
 * 所以详情端点一次返回，不额外开端点。
 */

import { Controller, Get, HttpCode, Param, Post, Query, UseGuards } from "@nestjs/common";
import { ERROR_CODES, PlatformError, successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { VersionSummary } from "../../application/lifecycle/version-lifecycle.repository";
import {
  DeprecateVersionUseCase,
  GetVersionUseCase,
  ListVersionsUseCase,
} from "../../application/lifecycle/version-lifecycle.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";

/** 分页默认值与上限（C-17：offset 分页，page 从 1 起，page_size 默认 20 上限 200）。 */
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 200;

/** `AgentVersion` 的响应形状（openapi `AgentVersion` schema）。 */
export interface AgentVersionPayload {
  readonly id: string;
  readonly agent_id: string;
  readonly version: string;
  readonly status: "active" | "deprecated" | "retired";
  readonly manifest_hash?: string;
  readonly changelog?: string;
  readonly deprecate_after?: string;
  readonly retire_after?: string;
  readonly created_at: string;
}

/** 版本列表的 `data`。 */
export interface VersionListPayload {
  readonly items: readonly AgentVersionPayload[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 版本详情的 `data`（`AgentVersion` + `manifest` + `capabilities`）。 */
export interface VersionDetailPayload extends AgentVersionPayload {
  readonly manifest: Record<string, unknown>;
  readonly capabilities: readonly CapabilityPayload[];
}

/** `Capability` 的响应形状（openapi `Capability` schema）。 */
export interface CapabilityPayload {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly input_schema: Record<string, unknown>;
  readonly output_schema: Record<string, unknown>;
  readonly supports_stream: boolean;
  readonly supports_async: boolean;
  readonly dangerous: boolean;
  readonly tags: readonly string[];
}

/** 废弃端点的 `data`。 */
export interface DeprecateVersionPayload {
  readonly version_id: string;
  readonly agent_id: string;
  readonly version: string;
  readonly status: "active" | "deprecated" | "retired";
  /** true = 本次真的发生了 `active → deprecated`；false = 幂等命中。 */
  readonly changed: boolean;
}

/**
 * 解析正整数型的查询参数。
 *
 * 缺失时用默认值；存在但不是正整数 → `10001`。
 * **不静默纠正**：把 `"abc"` 当成 1 处理，会让调用方以为自己看的是第 1 页，
 * 而实际请求的是别的页——错误会被藏起来。
 */
function parsePositiveInt(raw: unknown, field: string, fallback: number, maximum?: number): number {
  if (raw === undefined || raw === null || raw === "") {
    return fallback;
  }
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 必须是正整数`, {
      field,
      reason: "取值必须是大于等于 1 的整数",
    });
  }
  if (maximum !== undefined && value > maximum) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 超出上限`, {
      field,
      reason: `取值不得超过 ${maximum}`,
    });
  }
  return value;
}

/** 版本概要 → `AgentVersion` 响应体。 */
function toVersionPayload(summary: VersionSummary): AgentVersionPayload {
  return {
    id: summary.version_id,
    agent_id: summary.agent_id,
    version: summary.version,
    status: summary.status,
    ...(summary.manifest_hash === undefined ? {} : { manifest_hash: summary.manifest_hash }),
    ...(summary.changelog === undefined ? {} : { changelog: summary.changelog }),
    ...(summary.deprecate_after === undefined ? {} : { deprecate_after: summary.deprecate_after }),
    ...(summary.retire_after === undefined ? {} : { retire_after: summary.retire_after }),
    created_at: summary.created_at,
  };
}

@Controller("v1/projects/:project_id/agents/:agent_id/versions")
export class VersionLifecycleController {
  constructor(
    private readonly listUseCase: ListVersionsUseCase,
    private readonly getUseCase: GetVersionUseCase,
    private readonly deprecateUseCase: DeprecateVersionUseCase,
  ) {}

  /** 版本列表（分页）。 */
  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:version_read")
  async list(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Query("page") page?: string,
    @Query("page_size") pageSize?: string,
  ): Promise<Envelope<VersionListPayload>> {
    const pageNumber = parsePositiveInt(page, "page", DEFAULT_PAGE);
    const pageSizeNumber = parsePositiveInt(
      pageSize,
      "page_size",
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE,
    );

    const result = await this.listUseCase.execute(
      { agent_id: agentId, page: pageNumber, page_size: pageSizeNumber },
      ctx,
    );

    return successEnvelope<VersionListPayload>(
      {
        items: result.items.map(toVersionPayload),
        page: result.page,
        page_size: result.page_size,
        total: result.total,
        has_next: result.has_next,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }

  /** 版本详情。 */
  @Get(":version_id")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:version_read")
  async detail(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Param("version_id") versionId: string,
  ): Promise<Envelope<VersionDetailPayload>> {
    const result = await this.getUseCase.execute({ agent_id: agentId, version_id: versionId }, ctx);
    const version = result.version;

    return successEnvelope<VersionDetailPayload>(
      {
        ...toVersionPayload(version),
        manifest: version.manifest,
        capabilities: version.capabilities.map((capability) => ({
          id: capability.capability_id,
          name: capability.name,
          ...(capability.description === undefined ? {} : { description: capability.description }),
          input_schema: capability.input_schema,
          output_schema: capability.output_schema,
          supports_stream: capability.supports_stream,
          supports_async: capability.supports_async,
          dangerous: capability.dangerous,
          tags: capability.tags,
        })),
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }

  /**
   * 废弃版本（`active → deprecated`）。
   *
   * 幂等：对已是 `deprecated` 的版本重复调用返回 200 且状态不变；
   * 对 `retired`（终态）版本调用返回 `20018 VERSION_STATE_INVALID`。
   */
  @Post(":version_id/deprecate")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:version_deprecate")
  async deprecate(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Param("version_id") versionId: string,
  ): Promise<Envelope<DeprecateVersionPayload>> {
    const result = await this.deprecateUseCase.execute(
      { agent_id: agentId, version_id: versionId },
      ctx,
    );

    return successEnvelope<DeprecateVersionPayload>(
      {
        version_id: result.version_id,
        agent_id: result.agent_id,
        version: result.version,
        status: result.status,
        changed: result.changed,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }
}

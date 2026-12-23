/**
 * 智能体目录端点（接口层）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `listProjectAgents` / `getAgent` /
 *     `updateAgent` / `deleteAgent` / `createAgentVersion`；
 *   - `docs/contracts/api-index.md` §8（端点矩阵第 15~18、20 行）；
 *   - `docs/security/roles-permissions.md` §5（权限点与矩阵）；
 *   - `docs/platform/console-views.md` §4（列表页列定义与筛选）。
 *
 * ## 端点契约速览
 *
 * | operationId          | 路径                                                | 权限点                |
 * | -------------------- | --------------------------------------------------- | --------------------- |
 * | `listProjectAgents`  | `GET    /v1/projects/{project_id}/agents`            | `agent:read`          |
 * | `getAgent`           | `GET    /v1/projects/{project_id}/agents/{agent_id}` | `agent:read`          |
 * | `updateAgent`        | `PATCH  /v1/projects/{project_id}/agents/{agent_id}` | `agent:update`        |
 * | `deleteAgent`        | `DELETE /v1/projects/{project_id}/agents/{agent_id}` | `agent:delete`        |
 * | `createAgentVersion` | `POST   /v1/projects/{project_id}/agents/{agent_id}/versions` | `agent:version_create` |
 *
 * 五个端点都只接受 `user` 主体（api-index §8 矩阵的"认证主体"列）。
 *
 * ## 这一层只做三件事
 *
 *   ① **解析与校验入参**（CT-31）：枚举值、分页范围、未知字段；
 *   ② **把领域对象映射成契约形状**（`AgentSummary` / `AgentDetail` / `AgentVersion`）；
 *   ③ **决定 HTTP 状态码**（创建版本成功是 `201`，幂等命中是 `200`）。
 *
 * 业务判定（改动是否生效、破坏性变更是否放行）**不在这一层**——
 * 它们在用例层；接口层只负责把契约错误翻译成 HTTP。
 *
 * ## 为什么列表是"按部署分行"而不是"按智能体分行"
 *
 * 控制台列表要展示 `environment_id` / `deployment_id` / `version_id` / `weight`
 * （console-views §4.1），这些列都属于**部署绑定**而不是目录对象。
 * 同一个智能体在两个环境各部署一次，就是两行——否则权重列无处安放。
 *
 * ## 为什么拒绝未知参数
 *
 * 静默忽略未知过滤参数会让调用方拿到**未过滤**的全量结果：
 * "结果多了一倍"比"请求被拒"难查得多。所以未知键一律 `10001`。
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
  Res,
  UseGuards,
} from "@nestjs/common";
import { ERROR_CODES, PlatformError, successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AgentDetailRecord,
  AgentListFilters,
  AgentListRow,
} from "../../application/catalog/agent-catalog.repository";
import {
  CreateAgentVersionUseCase,
  DeleteAgentUseCase,
  GetAgentUseCase,
  ListProjectAgentsUseCase,
  UpdateAgentUseCase,
} from "../../application/catalog/agent-catalog.usecase";
import {
  AGENT_TYPES,
  AGENT_UPDATE_FIELDS,
  RUNTIME_STATUSES,
  UPDATABLE_CATALOG_STATUSES,
} from "../../domain/catalog/agent-catalog";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import {
  optionalStringValue,
  parseBooleanValue,
  parseEnumValue,
  parsePositiveInt,
  rejectUnknownKeys,
} from "../http/query";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";

/** 分页默认值与上限（C-17：offset 分页，page 从 1 起，page_size 默认 20 上限 200）。 */
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 200;

/** 列表端点允许的查询参数（其余一律拒）。 */
const LIST_QUERY_KEYS: readonly string[] = [
  "environment",
  "type",
  "runtime_status",
  "tag",
  "keyword",
  "status",
  "page",
  "page_size",
];

/** 创建版本端点允许的查询参数。 */
const CREATE_VERSION_QUERY_KEYS: readonly string[] = ["allow_breaking"];

/** 只需 `status()` 的最小响应面（避免引入 express 类型依赖）。 */
interface ResponseLike {
  status(code: number): ResponseLike;
}

/** `AgentSummary` 的响应形状（openapi `AgentSummary` schema）。 */
export interface AgentSummaryPayload {
  readonly id: string;
  readonly name: string;
  readonly display_name?: string;
  readonly type: string;
  readonly vendor?: string;
  readonly description?: string;
  readonly tags: readonly string[];
  readonly owner_team?: string;
  /** 当前部署绑定的版本号。 */
  readonly latest_version?: string;
  /** 目录对象生命周期状态（非部署态）。 */
  readonly status: string;
  /** 派生态：由 `deployment.status` + `instance.health_status` 合成。 */
  readonly runtime_status?: string;
  readonly deployment_id?: string;
  readonly version_id?: string;
  readonly environment_id?: string;
  readonly weight?: number;
  readonly qps?: number;
  readonly error_rate?: number;
  readonly p99_latency_ms?: number;
  readonly last_heartbeat_at?: string;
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

/** `AgentVersion` 的响应形状（openapi `AgentVersion` schema）。 */
export interface AgentVersionPayload {
  readonly id: string;
  readonly agent_id: string;
  readonly version: string;
  readonly status: string;
  readonly manifest_hash?: string;
  readonly changelog?: string;
  readonly deprecate_after?: string;
  readonly retire_after?: string;
  readonly created_at: string;
}

/** `AgentDependency` 的响应形状（openapi `AgentDependency` schema）。 */
export interface AgentDependencyPayload {
  readonly source_agent_id: string;
  readonly source_capability?: string;
  readonly target_agent_id: string;
  readonly target_capability?: string;
  readonly kind: string;
  readonly source: string;
}

/** 列表的 `data`。 */
export interface AgentListPayload {
  readonly items: readonly AgentSummaryPayload[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 详情的 `data`（openapi `AgentDetail` schema）。 */
export interface AgentDetailPayload extends AgentSummaryPayload {
  readonly capabilities: readonly CapabilityPayload[];
  readonly versions: readonly AgentVersionPayload[];
  readonly endpoints?: {
    readonly base_url?: string;
    readonly invoke_path?: string;
    readonly health_path?: string;
    readonly contract_mode?: string;
    readonly adapter?: string;
  };
  readonly credential_status: {
    readonly inbound_count: number;
    readonly outbound_count: number;
    readonly expiring_at?: string;
  };
  readonly dependencies: readonly AgentDependencyPayload[];
}

/** 更新端点的 `data`。 */
export interface AgentUpdatePayload {
  readonly agent_id: string;
  readonly changed: boolean;
  readonly changed_fields: readonly string[];
}

/** 删除端点的 `data`。 */
export interface AgentDeletePayload {
  readonly agent_id: string;
  readonly changed: boolean;
  readonly status: string;
}

/**
 * 列表行 → `AgentSummary`。
 *
 * 未定义的字段**整个不出现**，而不是出现一个 `null`——契约里"未定义"与
 * "值为 null"是两件事：控制台拿到 `null` 会渲染成"空"，拿到"字段不存在"
 * 才会走缺省展示（C-18）。
 */
function toSummaryPayload(row: AgentListRow): AgentSummaryPayload {
  return {
    id: row.agent_id,
    name: row.name,
    ...(row.display_name === undefined ? {} : { display_name: row.display_name }),
    type: row.type,
    ...(row.vendor === undefined ? {} : { vendor: row.vendor }),
    ...(row.description === undefined ? {} : { description: row.description }),
    tags: row.tags,
    ...(row.owner_team === undefined ? {} : { owner_team: row.owner_team }),
    latest_version: row.version,
    status: row.status,
    runtime_status: row.runtime_status,
    deployment_id: row.deployment_id,
    version_id: row.version_id,
    environment_id: row.environment_id,
    weight: row.weight,
    ...(row.qps === undefined ? {} : { qps: row.qps }),
    ...(row.error_rate === undefined ? {} : { error_rate: row.error_rate }),
    ...(row.p99_latency_ms === undefined ? {} : { p99_latency_ms: row.p99_latency_ms }),
    ...(row.last_heartbeat_at === undefined ? {} : { last_heartbeat_at: row.last_heartbeat_at }),
  };
}

/** 详情 → `AgentDetail`。 */
function toDetailPayload(detail: AgentDetailRecord): AgentDetailPayload {
  const agent = detail.agent;
  const deployment = detail.deployment;
  const endpoints = detail.endpoints;

  return {
    id: agent.agent_id,
    name: agent.name,
    ...(agent.display_name === undefined ? {} : { display_name: agent.display_name }),
    type: agent.type,
    ...(agent.vendor === undefined ? {} : { vendor: agent.vendor }),
    ...(agent.description === undefined ? {} : { description: agent.description }),
    tags: agent.tags,
    ...(agent.owner_team === undefined ? {} : { owner_team: agent.owner_team }),
    status: agent.status,
    ...(deployment === undefined
      ? {}
      : {
          latest_version: deployment.version,
          runtime_status: deployment.runtime_status,
          deployment_id: deployment.deployment_id,
          version_id: deployment.version_id,
          environment_id: deployment.environment_id,
          weight: deployment.weight,
        }),
    capabilities: detail.capabilities.map((capability) => ({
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
    versions: detail.versions.map((version) => ({
      id: version.version_id,
      agent_id: version.agent_id,
      version: version.version,
      status: version.status,
      ...(version.manifest_hash === undefined ? {} : { manifest_hash: version.manifest_hash }),
      ...(version.changelog === undefined ? {} : { changelog: version.changelog }),
      ...(version.deprecate_after === undefined
        ? {}
        : { deprecate_after: version.deprecate_after }),
      ...(version.retire_after === undefined ? {} : { retire_after: version.retire_after }),
      created_at: version.created_at,
    })),
    ...(endpoints === undefined
      ? {}
      : {
          endpoints: {
            ...(endpoints.base_url === undefined ? {} : { base_url: endpoints.base_url }),
            ...(endpoints.invoke_path === undefined ? {} : { invoke_path: endpoints.invoke_path }),
            ...(endpoints.health_path === undefined ? {} : { health_path: endpoints.health_path }),
            ...(endpoints.contract_mode === undefined
              ? {}
              : { contract_mode: endpoints.contract_mode }),
            ...(endpoints.adapter === undefined ? {} : { adapter: endpoints.adapter }),
          },
        }),
    credential_status: {
      inbound_count: detail.credential_status.inbound_count,
      outbound_count: detail.credential_status.outbound_count,
      ...(detail.credential_status.expiring_at === undefined
        ? {}
        : { expiring_at: detail.credential_status.expiring_at }),
    },
    dependencies: detail.dependencies.map((dependency) => ({
      source_agent_id: dependency.source_agent_id,
      ...(dependency.source_capability === undefined
        ? {}
        : { source_capability: dependency.source_capability }),
      target_agent_id: dependency.target_agent_id,
      ...(dependency.target_capability === undefined
        ? {}
        : { target_capability: dependency.target_capability }),
      kind: dependency.kind,
      source: dependency.source,
    })),
  };
}

/** 解析列表的过滤条件。 */
function parseListFilters(query: Record<string, unknown>): AgentListFilters {
  const environment = optionalStringValue(query["environment"], "environment");
  const type = parseEnumValue(query["type"], "type", AGENT_TYPES);
  const runtimeStatus = parseEnumValue(query["runtime_status"], "runtime_status", RUNTIME_STATUSES);
  const tag = optionalStringValue(query["tag"], "tag");
  const keyword = optionalStringValue(query["keyword"], "keyword");
  const status = parseEnumValue(query["status"], "status", UPDATABLE_CATALOG_STATUSES);

  return {
    ...(environment === undefined ? {} : { environment }),
    ...(type === undefined ? {} : { type }),
    ...(runtimeStatus === undefined ? {} : { runtime_status: runtimeStatus }),
    ...(tag === undefined ? {} : { tag }),
    ...(keyword === undefined ? {} : { keyword }),
    ...(status === undefined ? {} : { status }),
  };
}

/**
 * 更新请求体：必须是 JSON 对象，且只含 `AgentUpdate` 允许的字段。
 *
 * **字段内容**的校验（长度上限、`status` 取值）由用例层做——
 * 这里是**形状**校验：请求体不是对象、含未知字段，先拒掉。
 */
function parseUpdateBody(body: unknown): unknown {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体必须是 JSON 对象", {
      field: "body",
      reason: "请求体必须是 JSON 对象",
    });
  }
  rejectUnknownKeys(body as Record<string, unknown>, AGENT_UPDATE_FIELDS, "未知请求体字段");
  return body;
}

/**
 * 创建版本的请求体：只含 `manifest`。
 *
 * `dry_run` 在这里**不被支持**——它属于注册端点（`registerAgent`）的语义，
 * "只校验不落库"在版本链路里没有对应实现。与其静默忽略一个看起来合法的
 * 字段（调用方会以为没落库），不如明确拒掉。
 */
function parseCreateVersionBody(body: unknown): unknown {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体必须是 JSON 对象", {
      field: "body",
      reason: "请求体必须是 JSON 对象",
    });
  }
  const record = body as Record<string, unknown>;
  rejectUnknownKeys(record, ["manifest"], "未知请求体字段");
  if (record["manifest"] === undefined || record["manifest"] === null) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "缺少 manifest", {
      field: "manifest",
      reason: "必填字段缺失",
    });
  }
  return record["manifest"];
}

@Controller("v1/projects/:project_id/agents")
export class AgentCatalogController {
  constructor(
    private readonly listUseCase: ListProjectAgentsUseCase,
    private readonly getUseCase: GetAgentUseCase,
    private readonly updateUseCase: UpdateAgentUseCase,
    private readonly deleteUseCase: DeleteAgentUseCase,
    private readonly createVersionUseCase: CreateAgentVersionUseCase,
  ) {}

  /**
   * 项目内智能体列表（按部署分行）。
   */
  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:read")
  async list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<AgentListPayload>> {
    rejectUnknownKeys(query, LIST_QUERY_KEYS, "未知查询参数");

    const page = parsePositiveInt(query["page"], "page", DEFAULT_PAGE);
    const pageSize = parsePositiveInt(
      query["page_size"],
      "page_size",
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE,
    );

    const result = await this.listUseCase.execute(
      { filters: parseListFilters(query), page, page_size: pageSize },
      ctx,
    );

    return successEnvelope<AgentListPayload>(
      {
        items: result.items.map(toSummaryPayload),
        page: result.page,
        page_size: result.page_size,
        total: result.total,
        has_next: result.has_next,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }

  /**
   * 智能体详情。
   */
  @Get(":agent_id")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:read")
  async detail(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<AgentDetailPayload>> {
    rejectUnknownKeys(query, [], "未知查询参数");

    const detail = await this.getUseCase.execute({ agent_id: agentId }, ctx);

    return successEnvelope<AgentDetailPayload>(toDetailPayload(detail), {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /**
   * 更新智能体目录属性。
   *
   * 幂等语义在用例层：补丁与当前值一致时 `changed = false`，
   * **不落库、不写审计**。
   */
  @Patch(":agent_id")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:update")
  async update(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<AgentUpdatePayload>> {
    rejectUnknownKeys(query, [], "未知查询参数");
    const parsed = parseUpdateBody(body);

    const result = await this.updateUseCase.execute({ agent_id: agentId, body: parsed }, ctx);

    return successEnvelope<AgentUpdatePayload>(
      {
        agent_id: result.agent_id,
        changed: result.changed,
        changed_fields: result.changed_fields,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }

  /**
   * 删除智能体目录对象（软删除 + 部署绑定一并废弃）。
   *
   * 幂等：对已删除的对象再删一次返回 200 且 `changed = false`。
   */
  @Delete(":agent_id")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:delete")
  async remove(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<Envelope<AgentDeletePayload>> {
    rejectUnknownKeys(query, [], "未知查询参数");

    const result = await this.deleteUseCase.execute({ agent_id: agentId }, ctx);

    return successEnvelope<AgentDeletePayload>(
      { agent_id: result.agent_id, changed: result.changed, status: result.status },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }

  /**
   * 创建智能体的新版本。
   *
   * **状态码是动态的**（C-16）：
   *   - `201` —— 这次真的创建了版本；
   *   - `200` —— 幂等命中（同版本号 + 同 `manifest_hash`），没有创建新资源。
   *
   * 调用方要靠状态码判断"要不要刷新版本列表"——所以两者不能混为一谈。
   */
  @Post(":agent_id/versions")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:version_create")
  async createVersion(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) response: ResponseLike,
  ): Promise<Envelope<AgentVersionPayload>> {
    rejectUnknownKeys(query, CREATE_VERSION_QUERY_KEYS, "未知查询参数");
    const manifest = parseCreateVersionBody(body);
    const allowBreaking = parseBooleanValue(query["allow_breaking"], "allow_breaking") ?? false;

    const result = await this.createVersionUseCase.execute(
      { agent_id: agentId, manifest, allow_breaking: allowBreaking },
      ctx,
    );

    response.status(result.http_status);
    return successEnvelope<AgentVersionPayload>(
      {
        id: result.version_id,
        agent_id: result.agent_id,
        version: result.version,
        status: result.status,
        created_at: result.created_at,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }
}

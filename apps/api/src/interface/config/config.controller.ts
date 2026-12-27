/**
 * 智能体配置端点（读 / 写）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `getAgentConfig` / `putAgentConfig`；
 *   - `docs/contracts/api-index.md` §2.1（B 类路径）、§8.1 / §8.2（`If-None-Match` / `ETag`）、
 *     §3.1（`getAgentConfig` 是 Agent + User 双通道，`putAgentConfig` 只接受 User）；
 *   - `docs/security/secrets-config.md` §1 / §2 / §6（6 层继承、合并算法、ETag）；
 *   - `docs/conflict-ledger.md` **C-144**（锚点与并发语义）。
 *
 * ## 端点契约速览
 *
 * | operationId       | 路径                                    | 主体        | 权限点         |
 * | ----------------- | --------------------------------------- | ----------- | -------------- |
 * | `getAgentConfig`  | `GET /v1/agents/{agent_id}/config`      | Agent+User  | `config:read`  |
 * | `putAgentConfig`  | `PUT /v1/agents/{agent_id}/config`      | User        | `config:write` |
 *
 * ## 条件请求：两个头，两个方向
 *
 *   - `If-None-Match`（读）：命中 → **304**，不下发正文（SC-23 / SC-26）。
 *   - `If-Match`（写）：不命中 → **409**，拒绝这次写入（C-144）。
 *
 * 写侧为什么要乐观闸门：配置是**共享**的——同一条部署下的所有实例读同一份配置。
 * 两个人同时改同一个键时，后写的那次会把前一次的结果**静默覆盖**，
 * 而前一个人以为自己的改动生效了。`If-Match` 让这种情况变成一次显式的 409。
 *
 * ## 智能体主体以 key 反查为准
 *
 * `agent` 主体必须带 `X-Agent-Key`，服务端**以 key 反查出的 `agent_id` 为准**，
 * 路径里的那个只作一致性校验（AI-04 / AS-07 / C-93）。
 */

import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ERROR_CODES, PlatformError, successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { assertAgentScope } from "../../application/health/agent-scope";
import type { AuthenticatedPrincipal } from "../../application/auth/principal";
import {
  GetAgentConfigUseCase,
  type AgentConfigView,
} from "../../application/config/config-view.usecase";
import { PutAgentConfigUseCase } from "../../application/config/config-write.usecase";
import { etagMatches } from "../../application/config/config-etag";
import { AllowPrincipalTypes, AuthGuard, type AuthenticatedRequest } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";
import { optionalStringValue, rejectUnknownKeys } from "../http/query";
import { ResolveProjectScope } from "../http/project-scope";
import { AGENT_CONFIG_SCOPE_TOKEN } from "./agent-config-project-scope";

/** 允许的查询参数。 */
const CONFIG_QUERY_KEYS = ["deployment_id"];

/**
 * 响应对象（只用到本端点需要的几个能力）。
 *
 * ## 为什么 `GET` 要**自己**写响应
 *
 * `304` 是本端点唯一**没有正文**的成功响应，而 NestJS 的 `passthrough` 模式
 * 会在控制器返回**之后**再调一次 `res.status(200)`（`RouterExecutionContext`
 * → `RouterResponseController.apply` → `ExpressAdapter.reply`）——
 * 那会把 `res.status(304)` 覆盖成 200，客户端拿到的是"200 + 空正文"，
 * 增量拉取于是每次都以为自己**没变**。
 *
 * 另一条路（`passthrough: false`）则要自己 `json()` / `end()`，
 * 于是这里显式持有响应对象：`GET` 自己写，`PUT` 仍走 Nest 的返回值路径。
 */
interface ResponseLike {
  status(code: number): ResponseLike;
  setHeader(name: string, value: string): void;
  json(body: unknown): void;
  end(): void;
}

/** 响应 `data`（openapi `AgentConfig` schema）。 */
export type AgentConfigPayload = AgentConfigView;

/** 取出已认证主体（Guard 已挂 `req.auth`）。 */
function requirePrincipal(request: AuthenticatedRequest): AuthenticatedPrincipal {
  const auth = request.auth;
  if (auth === undefined) {
    throw new PlatformError(ERROR_CODES.UNAUTHENTICATED, "未认证");
  }
  return auth.principal;
}

/**
 * 解析并校验写配置的请求体。
 *
 * 请求体形如 `{ "items": { "timeout_ms": 10000 } }`：
 *   - `items` **必填**（openapi `required: [items]`）；
 *   - `items` 必须是 JSON 对象；
 *   - `items` **至少一个键**——空对象是一次"什么都没改"的写入，
 *     却会照样留下审计行与 `config.updated` 事件，
 *     让"这次配置动过"这件事变得不真实。
 *   - 顶层**不接受未知字段**（`additionalProperties: false`）。
 */
export function parseConfigItems(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体必须是 JSON 对象", {
      field: "body",
      reason: "请求体必须是 JSON 对象",
    });
  }
  const record = body as Record<string, unknown>;
  rejectUnknownKeys(record, ["items"], "未知请求体字段");

  const items = record["items"];
  if (items === undefined) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "items 必填", {
      field: "items",
      reason: "请求体必须包含 items",
    });
  }
  if (items === null || typeof items !== "object" || Array.isArray(items)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "items 必须是 JSON 对象", {
      field: "items",
      reason: "类型不合法",
    });
  }
  const entries = Object.entries(items as Record<string, unknown>);
  if (entries.length === 0) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "items 至少要有一个配置项", {
      field: "items",
      reason: "minProperties = 1，空对象不构成一次配置写入",
    });
  }
  return Object.fromEntries(entries);
}

@Controller("v1/agents/:agent_id/config")
export class AgentConfigController {
  constructor(
    private readonly viewUseCase: GetAgentConfigUseCase,
    private readonly putUseCase: PutAgentConfigUseCase,
  ) {}

  /**
   * 拉取配置（6 层合并后的结果）。
   *
   * 命中 `If-None-Match` → **304**（无正文）。
   *
   * 响应由本方法**自己写**（不是 Nest 的返回值路径）——原因见 `ResponseLike`
   * 的注释：`passthrough` 模式会把 `304` 覆盖成 `200`。
   */
  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user", "agent")
  @RequirePermission("config:read")
  @ResolveProjectScope(AGENT_CONFIG_SCOPE_TOKEN)
  async get(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Query() query: Record<string, unknown>,
    @Req() request: AuthenticatedRequest,
    @Headers("if-none-match") ifNoneMatch: string | undefined,
    @Res() response: ResponseLike,
  ): Promise<void> {
    rejectUnknownKeys(query, CONFIG_QUERY_KEYS, "未知查询参数");
    const deploymentId = optionalStringValue(query["deployment_id"], "deployment_id");

    const principal = requirePrincipal(request);
    if (principal.principal_type === "agent") {
      // AS-07 / AI-04：以 key 反查出的 agent_id 为准，路径里的只作一致性校验。
      assertAgentScope(principal, agentId);
    }

    const result = await this.viewUseCase.execute(
      {
        agent_id: agentId,
        ...(deploymentId === undefined ? {} : { deployment_id: deploymentId }),
      },
      ctx,
    );

    response.setHeader("ETag", result.etag);
    if (etagMatches(ifNoneMatch, result.etag)) {
      // 304 不带正文（RFC 9110 §15.4.5）。`ETag` 仍要回——客户端据此更新本地指纹。
      response.status(304).end();
      return;
    }

    response.status(200).json(
      successEnvelope<AgentConfigPayload>(
        {
          scope: result.view.scope,
          scope_id: result.view.scope_id,
          items: result.view.items,
          version: result.view.version,
          ...(result.view.updated_at === undefined ? {} : { updated_at: result.view.updated_at }),
        },
        { trace_id: ctx.trace_id, request_id: ctx.request_id },
      ),
    );
  }

  /**
   * 更新配置（写入**部署层**）。
   *
   * `If-Match` 不匹配 → **409**（C-144）。
   */
  @Put()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("config:write")
  @ResolveProjectScope(AGENT_CONFIG_SCOPE_TOKEN)
  async put(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
    @Headers("if-match") ifMatch: string | undefined,
    @Res({ passthrough: true }) response: ResponseLike,
  ): Promise<Envelope<AgentConfigPayload>> {
    rejectUnknownKeys(query, CONFIG_QUERY_KEYS, "未知查询参数");
    const deploymentId = optionalStringValue(query["deployment_id"], "deployment_id");
    const items = parseConfigItems(body);

    const result = await this.putUseCase.execute(
      {
        agent_id: agentId,
        ...(deploymentId === undefined ? {} : { deployment_id: deploymentId }),
        items,
        ...(ifMatch === undefined ? {} : { if_match: ifMatch }),
      },
      ctx,
    );

    response.setHeader("ETag", result.etag);
    return successEnvelope<AgentConfigPayload>(
      {
        scope: result.view.scope,
        scope_id: result.view.scope_id,
        items: result.view.items,
        version: result.view.version,
        ...(result.view.updated_at === undefined ? {} : { updated_at: result.view.updated_at }),
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }
}

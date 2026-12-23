/**
 * 凭证端点（**跨方向**统一表面）。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `listCredentials` / `createCredential` /
 * `rotateCredential` / `revokeCredential`、
 * `docs/contracts/api-index.md` §8（端点矩阵）、
 * `docs/security/auth-security.md` §5（入向 Agent Key 生命周期）、§6（出向凭证）、
 * §8（轮换与双活窗口）、`docs/security/secrets-config.md` §4.2（信封加密）、§5（轮换）。
 *
 * ## 端点契约速览
 *
 * | operationId        | 方法   | 路径                                    | 权限点              |
 * | ------------------ | ------ | --------------------------------------- | ------------------- |
 * | `listCredentials`  | GET    | `.../agents/{agent_id}/credentials`      | `credential:read`   |
 * | `createCredential` | POST   | `.../agents/{agent_id}/credentials`      | `credential:create` |
 * | `rotateCredential` | POST   | `.../credentials/{cred_id}/rotate`       | `credential:rotate` |
 * | `revokeCredential` | DELETE | `.../credentials/{cred_id}`              | `credential:revoke` |
 *
 * 四个端点都只接受 `user` 主体（api-index §8 矩阵的"认证主体"列）。
 *
 * ## 路径不带方向，方向由端点自己判定
 *
 * 凭证分存两张表（`agent_credentials_inbound` / `agent_credentials_outbound`），
 * 但端点路径**只有一个**。于是：
 *
 *   - `createCredential` 依据**请求体的 `direction`** 分派；
 *   - `rotateCredential` / `revokeCredential` 依据**目录查到的 `direction`** 分派；
 *   - `listCredentials` 返回**跨方向**合并后的结果。
 *
 * 这些分派全部发生在用例层（`application/credentials/credential.usecase.ts`），
 * 接口层只负责 HTTP 表面：参数解析、包络装配、错误码映射。
 *
 * ## 明文只出现一次
 *
 * 创建 / 轮换响应里带一次 `key`（AS-22），列表响应**永不**带。
 * 托管形态（调用方自带 `secret_ref`）下平台从未持有明文，
 * 所以创建响应里**也没有** `key`——那不是"漏了"，是本来就没有。
 *
 * ## 两个方向的双活窗口相反
 *
 * 入向轮换保留一段双活窗口（默认 `AUTH_CREDENTIAL_GRACE_MULTIPLIER` ×
 * `heartbeat_interval_sec`，AS-21），让还没来得及换密钥的智能体继续可用；
 * 出向轮换**没有**这个窗口（SC-22），旧密文**立即作废**。
 * 因此 `rotateCredential` 的响应里 `grace_until` **入向有、出向恒无**。
 *
 * ## `header` 不落库
 *
 * `CredentialCreate.header`（出向请求头名）在契约里存在，但**权威来源是 Manifest 的
 * `auth.header`**——凭证表里不存它（DDL `agent_credentials_outbound` 无此列）。
 * 这里是入参透传，不参与落库与响应。
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ERROR_CODES, PlatformError, successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  CreateCredentialUseCase,
  ListCredentialsUseCase,
  RevokeCredentialUseCase,
  RotateCredentialUseCase,
} from "../../application/credentials/credential.usecase";
import type { CredentialView } from "../../application/credentials/credential-view";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";

/** 分页默认值与上限（C-17：offset 分页，page 从 1 起，page_size 默认 20 上限 200）。 */
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 200;

/** `Credential` 的响应形状（openapi `components.schemas.Credential`）。 */
export interface CredentialPayload {
  readonly id: string;
  readonly agent_id: string;
  readonly direction: string;
  readonly type: string;
  readonly key_prefix: string;
  readonly status: string;
  readonly expires_at?: string;
  readonly last_used_at?: string;
  readonly created_at: string;
}

/** 凭证列表的 `data`。 */
export interface CredentialListPayload {
  readonly items: readonly CredentialPayload[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 创建响应的 `data`（`Credential` + 一次明文）。 */
export interface CredentialCreatedPayload extends CredentialPayload {
  readonly key?: string;
}

/** 轮换响应的 `data`（`Credential` + 新明文 + 双活窗口）。 */
export interface CredentialRotatedPayload extends CredentialPayload {
  readonly key: string;
  readonly grace_until?: string;
}

/** 吊销响应的 `data`。 */
export interface CredentialRevokedPayload {
  readonly credential_id: string;
  readonly status: string;
  /** true = 本次真的发生了状态变更；false = 幂等命中（状态未变）。 */
  readonly changed: boolean;
}

/** 创建请求体（openapi `components.schemas.CredentialCreate`）。 */
export interface CredentialCreateBody {
  readonly direction: string;
  readonly type: string;
  readonly secret_ref?: string;
  readonly header?: string;
  readonly expires_at?: string;
}

/**
 * 解析正整数型的查询参数。
 *
 * 缺失时用默认值；存在但不是正整数 → `10001`。
 * **不静默纠正**（CT-31）：把 `"abc"` 当成 1 处理，会让调用方以为自己看的是第 1 页。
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

/** 凭证视图 → `Credential` 响应体。 */
function toCredentialPayload(credential: CredentialView): CredentialPayload {
  return {
    id: credential.id,
    agent_id: credential.agent_id,
    direction: credential.direction,
    type: credential.type,
    key_prefix: credential.key_prefix,
    status: credential.status,
    ...(credential.expires_at === undefined ? {} : { expires_at: credential.expires_at }),
    ...(credential.last_used_at === undefined ? {} : { last_used_at: credential.last_used_at }),
    created_at: credential.created_at,
  };
}

@Controller("v1/projects/:project_id/agents/:agent_id/credentials")
export class CredentialController {
  constructor(
    private readonly listUseCase: ListCredentialsUseCase,
    private readonly createUseCase: CreateCredentialUseCase,
    private readonly rotateUseCase: RotateCredentialUseCase,
    private readonly revokeUseCase: RevokeCredentialUseCase,
  ) {}

  /** 凭证列表（分页）。**永不**返回明文。 */
  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("credential:read")
  async list(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Query("page") page?: string,
    @Query("page_size") pageSize?: string,
  ): Promise<Envelope<CredentialListPayload>> {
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

    return successEnvelope<CredentialListPayload>(
      {
        items: result.items.map((item) => toCredentialPayload(item)),
        page: result.page,
        page_size: result.page_size,
        total: result.total,
        has_next: result.has_next,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }

  /**
   * 新建凭证。明文**仅本次**返回。
   *
   * `direction` 原样透传给用例层判定（入向 / 出向），接口层**不**替它做归一化——
   * 归一化与拒绝都发生在用例层，规则只有一处。
   */
  @Post()
  @HttpCode(201)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("credential:create")
  async create(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Body() body: CredentialCreateBody,
  ): Promise<Envelope<CredentialCreatedPayload>> {
    const result = await this.createUseCase.execute(
      {
        agent_id: agentId,
        direction: body.direction,
        type: body.type,
        secret_ref: body.secret_ref,
        header: body.header,
        expires_at: body.expires_at,
      },
      ctx,
    );

    return successEnvelope<CredentialCreatedPayload>(
      {
        ...toCredentialPayload(result.credential),
        ...(result.key === undefined ? {} : { key: result.key }),
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }

  /**
   * 轮换凭证。
   *
   * 入向**有**双活窗口（AS-21，`grace_until` 有值）；出向**没有**（SC-22，`grace_until` 恒为空）。
   */
  @Post(":cred_id/rotate")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("credential:rotate")
  async rotate(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Param("cred_id") credentialId: string,
  ): Promise<Envelope<CredentialRotatedPayload>> {
    const result = await this.rotateUseCase.execute(
      { agent_id: agentId, credential_id: credentialId },
      ctx,
    );

    return successEnvelope<CredentialRotatedPayload>(
      {
        ...toCredentialPayload(result.credential),
        key: result.key,
        ...(result.grace_until === undefined ? {} : { grace_until: result.grace_until }),
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }

  /** 吊销凭证（立即生效，泄漏应急用）。幂等。 */
  @Delete(":cred_id")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("credential:revoke")
  async revoke(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Param("cred_id") credentialId: string,
  ): Promise<Envelope<CredentialRevokedPayload>> {
    const result = await this.revokeUseCase.execute(
      { agent_id: agentId, credential_id: credentialId },
      ctx,
    );

    return successEnvelope<CredentialRevokedPayload>(
      {
        credential_id: result.credential_id,
        status: result.status,
        changed: result.changed,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }
}

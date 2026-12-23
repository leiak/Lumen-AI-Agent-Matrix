/**
 * 自举凭证端点（HTTP 表面）。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `createBootstrapCredential` /
 * `listBootstrapCredentials` / `revokeBootstrapCredential`、
 * `docs/contracts/api-index.md` §4（端点矩阵）、§5.1（AI-23）、
 * `docs/security/auth-security.md` §5.4.1（发放流程）、
 * `docs/security/roles-permissions.md` §2.3（权限点）。
 *
 * ## 端点契约速览
 *
 * | operationId                | 方法   | 路径                                    | 权限点                       |
 * | -------------------------- | ------ | --------------------------------------- | ---------------------------- |
 * | `listBootstrapCredentials`  | GET    | `.../bootstrap-credentials`              | `bootstrap_credential:read`   |
 * | `createBootstrapCredential` | POST   | `.../bootstrap-credentials`              | `bootstrap_credential:create` |
 * | `revokeBootstrapCredential` | DELETE | `.../bootstrap-credentials/{cred_id}`    | `bootstrap_credential:revoke` |
 *
 * 三个端点都只接受 `user` 主体，且三个权限点**只授予 `project_owner`**
 * （RP-14）——`project_admin` 不具备签发权。
 *
 * ## 路径带 `project_id`、作用面却是租户
 *
 * 路径里的 `project_id` **只**决定"谁能签发"与"审计归属"（`audit_events.project_id`）；
 * 凭证本身的作用面由 `scope='tenant'` 决定，覆盖本租户内**任意项目**的注册端点
 * （AS-29）。跨项目注册的越权面已登记为残余风险（threat-model R-13）。
 *
 * ## 明文只出现一次
 *
 * 签发响应里带一次 `key`（AS-22），列表响应**永不**带。
 *
 * ## 签发端点**不提供幂等语义**（AI-23）
 *
 * 本端点**不接受** `Idempotency-Key`：幂等要存"首次结果"，而首次结果里含明文，
 * 存它等于平台持有明文（与 AS-14 冲突）。重复调用会得到**另一把**不同的 key。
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
  CreateBootstrapCredentialUseCase,
  ListBootstrapCredentialsUseCase,
  RevokeBootstrapCredentialUseCase,
} from "../../application/credentials/bootstrap-credential.usecase";
import type { BootstrapCredentialView } from "../../application/credentials/bootstrap-credential.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";

/** 分页默认值与上限（C-17：offset 分页，page 从 1 起，page_size 默认 20 上限 200）。 */
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 200;

/** `BootstrapCredential` 的响应形状（openapi `components.schemas.BootstrapCredential`）。 */
export interface BootstrapCredentialPayload {
  readonly id: string;
  readonly type: string;
  readonly scope: string;
  readonly status: string;
  readonly key_prefix: string;
  readonly expires_at?: string;
  readonly last_used_at?: string;
  readonly created_at: string;
}

/** 列表的 `data`。 */
export interface BootstrapCredentialListPayload {
  readonly items: readonly BootstrapCredentialPayload[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 签发响应的 `data`（`BootstrapCredential` + 一次明文）。 */
export interface BootstrapCredentialCreatedPayload extends BootstrapCredentialPayload {
  readonly key: string;
}

/** 吊销响应的 `data`。 */
export interface BootstrapCredentialRevokedPayload {
  readonly credential_id: string;
  readonly status: string;
  /** true = 本次真的发生了状态变更；false = 幂等命中（状态未变）。 */
  readonly changed: boolean;
}

/** 签发请求体（openapi `components.schemas.BootstrapCredentialCreate`）。 */
export interface BootstrapCredentialCreateBody {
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

/** 凭证视图 → `BootstrapCredential` 响应体。 */
function toPayload(credential: BootstrapCredentialView): BootstrapCredentialPayload {
  return {
    id: credential.id,
    type: credential.type,
    scope: credential.scope,
    status: credential.status,
    key_prefix: credential.key_prefix,
    ...(credential.expires_at === undefined ? {} : { expires_at: credential.expires_at }),
    ...(credential.last_used_at === undefined ? {} : { last_used_at: credential.last_used_at }),
    created_at: credential.created_at,
  };
}

@Controller("v1/projects/:project_id/bootstrap-credentials")
export class BootstrapCredentialController {
  constructor(
    private readonly listUseCase: ListBootstrapCredentialsUseCase,
    private readonly createUseCase: CreateBootstrapCredentialUseCase,
    private readonly revokeUseCase: RevokeBootstrapCredentialUseCase,
  ) {}

  /** 自举凭证列表（分页，按**租户**）。**永不**返回明文。 */
  @Get()
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("bootstrap_credential:read")
  async list(
    @Ctx() ctx: RequestContext,
    @Query("page") page?: string,
    @Query("page_size") pageSize?: string,
  ): Promise<Envelope<BootstrapCredentialListPayload>> {
    const pageNumber = parsePositiveInt(page, "page", DEFAULT_PAGE);
    const pageSizeNumber = parsePositiveInt(
      pageSize,
      "page_size",
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE,
    );

    const result = await this.listUseCase.execute(
      { page: pageNumber, page_size: pageSizeNumber },
      ctx,
    );

    return successEnvelope<BootstrapCredentialListPayload>(
      {
        items: result.items.map((item) => toPayload(item)),
        page: result.page,
        page_size: result.page_size,
        total: result.total,
        has_next: result.has_next,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }

  /**
   * 签发一把**租户级**自举凭证。明文**仅本次**返回。
   *
   * 有效期由**服务端**定死（AS-30）：请求体只能要更早的 `expires_at`；
   * 超上限的判定在用例层，接口层原样透传。
   */
  @Post()
  @HttpCode(201)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("bootstrap_credential:create")
  async create(
    @Ctx() ctx: RequestContext,
    @Body() body: BootstrapCredentialCreateBody,
  ): Promise<Envelope<BootstrapCredentialCreatedPayload>> {
    const result = await this.createUseCase.execute({ expires_at: body.expires_at }, ctx);

    return successEnvelope<BootstrapCredentialCreatedPayload>(
      { ...toPayload(result.credential), key: result.key },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }

  /** 吊销自举凭证（立即生效，AS-31；不级联到已签发的 Agent Key，AS-32）。幂等。 */
  @Delete(":cred_id")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("bootstrap_credential:revoke")
  async revoke(
    @Ctx() ctx: RequestContext,
    @Param("cred_id") credentialId: string,
  ): Promise<Envelope<BootstrapCredentialRevokedPayload>> {
    const result = await this.revokeUseCase.execute({ credential_id: credentialId }, ctx);

    return successEnvelope<BootstrapCredentialRevokedPayload>(
      {
        credential_id: result.credential_id,
        status: result.status,
        changed: result.changed,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }
}

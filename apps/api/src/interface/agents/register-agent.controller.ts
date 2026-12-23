/**
 * 智能体注册端点。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `registerAgent`、
 * `docs/contracts/api-index.md` §8.1（认证与幂等键头）、
 * `docs/security/auth-security.md` §1.2（逐接口认证矩阵）、§2（7 步流水线）。
 *
 * ## 端点契约速览
 *
 * | 项              | 值                                                       |
 * | --------------- | -------------------------------------------------------- |
 * | 路径            | `POST /v1/projects/{project_id}/agents/register`         |
 * | 允许主体        | `agent_bootstrap` / `user`（**不含** `agent`，见 AS-03）  |
 * | 权限点          | `agent:register`                                          |
 * | 幂等键          | `Idempotency-Key` **请求头**（C-70，不进请求体）          |
 * | 成功状态码      | `201` 新建 / `200` 幂等命中 / `200` `dry_run`             |
 * | 失败            | 非 2xx + 恒定 6 字段包络（`PlatformExceptionFilter` 统一） |
 *
 * ## 为什么成功状态码是"动态"的
 *
 * OpenAPI 里 `registerAgent` 同时声明了 `201` 与 `200`：
 * `201` 表示"这次真的创建了资源"，`200` 表示"幂等命中，没创建新资源"。
 * 两者**不能**混为一谈——调用方要靠状态码判断"要不要把返回的凭证存下来"：
 * `201` 的响应里有一次性明文 Agent Key，`200` 的响应里**没有**（TC-CRED-LEAK-1）。
 *
 * 所以这里用 `@Res({ passthrough: true })` 显式设状态码，
 * 而不是让 NestJS 用 `@Post` 的默认 `201`。
 *
 * ## `dry_run` 的响应形态
 *
 * `dry_run = true` 时**只校验不落库**，返回的 `data` 是
 * `{valid, errors[]}`（与 `validateManifest` 的响应同形），
 * 形状与 `RegisterResponse` 不同，所以这是 `oneOf` 而不是同一个 schema。
 */

import { Body, Controller, Headers, Post, Res, UseGuards } from "@nestjs/common";
import { ERROR_CODES, PlatformError, successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { ManifestValidationError } from "../../domain/registration/manifest-validator";
import { RegisterAgentUseCase } from "../../application/registration/register-agent.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";
import { readIdempotencyKey } from "../http/request-headers";

/** 只需 `status()` 的最小响应面（避免引入 express 类型依赖）。 */
interface ResponseLike {
  status(code: number): ResponseLike;
}

/** 注册成功后的 `data`。 */
export interface RegisterResponseData {
  readonly agent_id: string;
  readonly version_id: string;
  readonly deployment_id: string;
  readonly instance_id: string;
  readonly environment_id: string;
  readonly status: "registering" | "enabled";
  /** 一次性入向 Agent Key；幂等命中时**没有**这个字段。 */
  readonly credential?: {
    readonly type: string;
    readonly key: string;
    readonly expires_at: string | undefined;
  };
  readonly idempotent: boolean;
}

/** `dry_run = true` 时的 `data`。 */
export interface ValidationResultData {
  readonly valid: boolean;
  readonly errors: readonly ManifestValidationError[];
}

/** 请求体（`RegisterRequest`）。 */
interface RegisterRequestBody {
  readonly manifest: unknown;
  readonly dry_run?: boolean;
}

/**
 * 解析并校验请求体。
 *
 * `additionalProperties: false` 是 OpenAPI 里写死的约束，
 * 服务端**必须**真的拒绝未知字段——否则契约说的是一回事、代码做的是另一回事，
 * 调用方传错了字段却拿到 201，错误会一路沉到运行期。
 */
function parseRegisterRequest(body: unknown): RegisterRequestBody {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体必须是 JSON 对象", {
      field: "body",
      reason: "请求体必须是 JSON 对象",
    });
  }
  const record = body as Record<string, unknown>;

  const unknownKeys = Object.keys(record).filter((key) => key !== "manifest" && key !== "dry_run");
  const unknownKey = unknownKeys[0];
  if (unknownKey !== undefined) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体含未知字段", {
      field: unknownKey,
      reason: `未知字段：${unknownKeys.join("、")}`,
    });
  }

  if (record["manifest"] === undefined) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "缺少 manifest", {
      field: "manifest",
      reason: "必填字段缺失",
    });
  }
  const dryRun = record["dry_run"];
  if (dryRun !== undefined && typeof dryRun !== "boolean") {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "dry_run 必须是布尔值", {
      field: "dry_run",
      reason: "类型不合法",
    });
  }
  return { manifest: record["manifest"], dry_run: dryRun };
}

@Controller("v1/projects/:project_id/agents")
export class RegisterAgentController {
  constructor(private readonly useCase: RegisterAgentUseCase) {}

  /**
   * 注册智能体。
   *
   * `@AllowPrincipalTypes("agent_bootstrap", "user")` 来自 auth-security §1.2
   * 的 `registerAgent` 行（scheme = `agentBootstrapKey | userJwt`）——
   * **不含** `agent`，因此"用智能体的 Agent Key 去注册新智能体"会被拒（AS-03）。
   */
  @Post("register")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("agent_bootstrap", "user")
  @RequirePermission("agent:register")
  async register(
    @Ctx() ctx: RequestContext,
    @Body() body: unknown,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Res({ passthrough: true }) response: ResponseLike,
  ): Promise<Envelope<RegisterResponseData | ValidationResultData>> {
    const request = parseRegisterRequest(body);
    const idempotencyKey = readIdempotencyKey(headers);

    const result = await this.useCase.execute(
      {
        manifest: request.manifest,
        dry_run: request.dry_run,
        idempotency_key: idempotencyKey,
      },
      ctx,
    );

    const envelopeContext = { trace_id: ctx.trace_id, request_id: ctx.request_id };

    if (result.kind === "dry_run") {
      response.status(200);
      return successEnvelope<ValidationResultData>(
        { valid: result.valid, errors: result.errors },
        envelopeContext,
      );
    }

    response.status(result.http_status);
    const data: RegisterResponseData = {
      agent_id: result.agent_id,
      version_id: result.version_id,
      deployment_id: result.deployment_id,
      instance_id: result.instance_id,
      environment_id: result.environment_id,
      status: result.status,
      idempotent: result.idempotent,
      // 幂等命中时**不重发凭证明文**（C-69 / TC-CRED-LEAK-1）：
      // 字段整个不出现，而不是出现一个空值——空值会被误读成"凭证为空"。
      ...(result.credential === undefined
        ? {}
        : {
            credential: {
              type: result.credential.type,
              key: result.credential.key,
              expires_at: result.credential.expires_at,
            },
          }),
    };
    return successEnvelope<RegisterResponseData>(data, envelopeContext);
  }
}

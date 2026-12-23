/**
 * `Authorization: Bearer <JWT>` → `user` 认证主体。
 *
 * 契约依据：`docs/security/auth-security.md` §3.1（必填 claims）、§3.3（校验顺序）、
 * AS-09（过期与签名无效**不合并**）、AS-10（JWKS 拉取失败不放行旧缓存）。
 *
 * ## 校验顺序（§3.3，逐条对应）
 *
 * ```text
 * 1. 取 Bearer 令牌；缺失或格式非法 → 40002
 * 2. 验签（JWKS）                    → 签名不通过 → 40002
 * 3. 校验 iss                         → 不匹配   → 40002
 * 4. 校验 aud                         → 不包含   → 40002
 * 5. 校验 exp                         → 已过期   → 40006（可刷新重试）
 * 6. 取 sub / tenant_id               → 缺失     → 40002
 * ```
 *
 * 步骤 3~6 由 `jose` 的 `jwtVerify` 一次性完成（claim 校验失败抛
 * `JWTClaimValidationFailed`）；但**过期必须单独识别**——
 * `JWTExpired` 是 `JWTClaimValidationFailed` 的子类，先判它才能把
 * `40006`（可刷新重试）与 `40002`（不可重试）分开（AS-09）。
 *
 * ## `roles` claim 不参与授权
 *
 * JWT 里的 `roles` / `projects` 只是**缓存**（AS-11：claim 是缓存，表是真源）。
 * 真正的角色在 `project_members` 里查（`AuthorizationService` 负责）。
 * 因此本解析器**只取** `sub` 与 `tenant_id`，不读 `roles`。
 *
 * > `tenant_id` 是例外：它不是角色，而是**租户边界本身**，
 * > 必须来自**签名背书**的令牌，不能由调用方在请求里指定。
 */

import { createRemoteJWKSet, jwtVerify, errors as joseErrors } from "jose";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import type { AuthenticatedPrincipal } from "../../application/auth/principal";
import { readBearerToken } from "../../interface/http/request-headers";

/** 构造参数。 */
export interface JwtPrincipalResolverOptions {
  /** OIDC issuer（`iss` 必须精确匹配）；不配置则不校验 `iss`。 */
  readonly issuer?: string;
  /** 受众（`aud` 必须包含）；不配置则不校验 `aud`。 */
  readonly audience?: string;
  /** 时钟容差（秒）——容忍签发方与本机之间的秒级偏差。 */
  readonly clockToleranceSeconds?: number;
  /** JWKS 地址；不配置则 `user` 主体认证不可用。 */
  readonly jwksUrl?: string;
}

export class JwtPrincipalResolver {
  private readonly jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

  constructor(private readonly options: JwtPrincipalResolverOptions) {
    if (options.jwksUrl !== undefined) {
      this.jwks = createRemoteJWKSet(new URL(options.jwksUrl), {
        // AS-10：JWKS 拉取失败**不放行旧缓存**（fail-closed）。
        // 放行旧缓存意味着"已吊销的令牌在一段时间内仍然可用"，
        // 而吊销令牌本来就是为了应急止损用的。
        cooldownDuration: 30,
        cacheMaxAge: 5 * 60 * 1000,
      });
    }
  }

  /** 从请求头解析 Bearer 令牌并验证。 */
  async resolve(
    headers: Record<string, string | string[] | undefined>,
  ): Promise<AuthenticatedPrincipal> {
    const token = readBearerToken(headers);
    if (token === undefined) {
      throw new PlatformError(ERROR_CODES.UNAUTHENTICATED, "缺少 Authorization 头");
    }
    if (this.jwks === undefined) {
      // 配置缺失属于**部署问题**，但对外只能表现为"认证失败"——
      // 泄露"本平台没配 OIDC"没有给调用方带来任何好处。
      throw new PlatformError(ERROR_CODES.UNAUTHENTICATED, "未配置 OIDC 认证后端");
    }

    let payload;
    try {
      const verified = await jwtVerify(token, this.jwks, {
        ...(this.options.issuer === undefined ? {} : { issuer: this.options.issuer }),
        ...(this.options.audience === undefined ? {} : { audience: this.options.audience }),
        ...(this.options.clockToleranceSeconds === undefined
          ? {}
          : { clockTolerance: this.options.clockToleranceSeconds }),
      });
      payload = verified.payload;
    } catch (error) {
      throw this.classify(error);
    }

    const subject =
      typeof payload.sub === "string" && payload.sub.length > 0 ? payload.sub : undefined;
    const tenantId =
      typeof payload["tenant_id"] === "string" && payload["tenant_id"].length > 0
        ? payload["tenant_id"]
        : undefined;
    if (subject === undefined || tenantId === undefined) {
      throw new PlatformError(ERROR_CODES.UNAUTHENTICATED, "JWT 缺少 sub 或 tenant_id");
    }

    return {
      principal_type: "user",
      subject,
      tenant_id: tenantId,
      agent_id: undefined,
      credential_id: undefined,
    };
  }

  /** 把 jose 的异常翻译成契约错误码（§3.3 + AS-09）。 */
  private classify(error: unknown): PlatformError {
    if (error instanceof joseErrors.JWTExpired) {
      // AS-09：过期是"可刷新重试"，单独用 40006。
      return new PlatformError(ERROR_CODES.TOKEN_EXPIRED, "令牌已过期");
    }
    if (error instanceof joseErrors.JOSEError) {
      // 其余 JOSE 错误（签名不通过、claim 不匹配、格式非法……）一律 40002。
      return new PlatformError(ERROR_CODES.UNAUTHENTICATED, "令牌校验失败", {
        reason: error.code,
      });
    }
    return new PlatformError(ERROR_CODES.UNAUTHENTICATED, "令牌校验失败");
  }
}

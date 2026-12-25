/**
 * 请求上下文装配。
 *
 * 契约依据：
 *   - `docs/security/roles-permissions.md` §5.1（权限求值算法 Step 0 ~ Step 2）；
 *   - `docs/security/auth-security.md` §1.2（逐接口认证矩阵）；
 *   - `docs/domain/tenancy-isolation.md` §3（认证主体与租户上下文的来源）。
 *
 * ## Step 0：主体类型分流（RP-03）
 *
 * ```text
 * subjectType != 'user'  → 走凭据鉴权路径，不做 RBAC
 * subjectType == 'user'  → 进入 Step 1（查 project_members 拿角色）
 * ```
 *
 * ## Step 1：角色从表里读，不从 JWT claim 读（AS-11）
 *
 * 成员被移除后，令牌未必过期，但权限必须立刻消失。
 *
 * ## Step 6：租户边界
 *
 * 资源租户 != `ctx.tenant_id` → `40003 TENANT_FORBIDDEN`。
 * bootstrap 主体尤其要查：它的租户来自凭证，而路径里的 `project_id` 是客户端给的。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import {
  hasPermission,
  type PermissionPoint,
  type RequestContext,
  type Role,
} from "@agentvisor/tenancy";

import type { AuthenticatedPrincipal } from "../auth/principal";
import type { AuthorizationRepository } from "./authorization.repository";

/** 装配上下文所需的最小信息。 */
export interface RequestIdentity {
  readonly trace_id: string;
  readonly request_id: string;
  /** W3C `traceparent`；缺省时下游不传播（不伪造）。 */
  readonly traceparent?: string;
}

/** 装配出来的上下文 + 主体。 */
export interface AuthorizedRequest {
  readonly principal: AuthenticatedPrincipal;
  readonly ctx: RequestContext;
}

export class AuthorizationService {
  constructor(private readonly repository: AuthorizationRepository) {}

  /**
   * 装配请求上下文。
   *
   * @param principal 已认证的主体
   * @param projectId 路径里的项目 id
   * @param identity 链路标识
   */
  async authorize(
    principal: AuthenticatedPrincipal,
    projectId: string,
    identity: RequestIdentity,
  ): Promise<AuthorizedRequest> {
    const base = {
      tenant_id: principal.tenant_id,
      project_id: projectId,
      subject: principal.subject,
      principal_type: principal.principal_type,
      roles: [] as readonly Role[],
      trace_id: identity.trace_id,
      request_id: identity.request_id,
      traceparent: identity.traceparent,
    };

    if (principal.principal_type !== "user") {
      // 凭据鉴权路径：只要项目确实属于本租户就行（RP-03）。
      // 但**没有**项目上下文的端点（心跳 / 状态上报）不做这项校验——
      // 它们的租户边界由凭证反查保证（CT-51 / C-85 / AS-08），
      // 而 `project_id` 恒为空串 `""`，拿空串去查项目归属只会得到"查不到"。
      if (projectId.length > 0) {
        await this.assertProjectInTenant(base, projectId);
      }
      return { principal, ctx: base };
    }

    // Step 1：角色集合（表是真源，claim 只是缓存）。
    const roles = await this.repository.findProjectRoles(base, principal.subject);
    if (roles.length === 0) {
      throw new PlatformError(ERROR_CODES.PROJECT_FORBIDDEN, "无权访问该项目", {
        project_id: projectId,
      });
    }
    return { principal, ctx: { ...base, roles } };
  }

  /**
   * 权限点判定（Step 3）。
   *
   * 失败写审计 `authorization.denied`（RP-12）由调用方负责——本方法只做判定，
   * 不做副作用，保持可单测。
   */
  static hasPermission(ctx: RequestContext, permission: PermissionPoint): boolean {
    if (ctx.principal_type !== "user") {
      // 非 user 主体不走 RBAC：它们的权限来自持有的凭证。
      return true;
    }
    return hasPermission(ctx, permission);
  }

  /** 项目必须属于本租户（Step 6）。 */
  private async assertProjectInTenant(ctx: RequestContext, projectId: string): Promise<void> {
    const tenantId = await this.repository.findProjectTenant(ctx, projectId);
    if (tenantId === null || tenantId !== ctx.tenant_id) {
      throw new PlatformError(ERROR_CODES.TENANT_FORBIDDEN, "项目不属于当前租户", {
        project_id: projectId,
      });
    }
  }
}

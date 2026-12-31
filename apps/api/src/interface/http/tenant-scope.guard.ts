/**
 * 租户作用域端点的权限 Guard。
 *
 * 契约依据：规则 **RP-15**（租户作用域端点的授权）、规则 **RP-11**
 * （`40004` 只表达 RBAC 判定失败）、`docs/security/roles-permissions.md` §5.1 Step 3。
 *
 * ## 与 `PermissionGuard` 的差别
 *
 * 判定**权限点**的部分完全一样（`hasPermission(ctx, permission)`）。
 * 差别只有一处：**租户自举**（RP-15 ④）。
 *
 * 本租户下**一个项目都没有**时，允许创建首个项目——创建者自动成为它的 owner。
 * 理由：租户里没有项目时，"谁有权创建"这件事**没有可继承的身份**，
 * 而 RBAC 的真源（`project_members`）此刻是空的。
 * 如果不放行，平台就永远开不出第一个项目。
 *
 * 放行**不代表**放宽后续操作：项目一旦建成，创建者就是它的 `project_owner`，
 * 之后的权限判定完全回到常规路径。
 *
 * ## 为什么"列表"也要开这条口子
 *
 * 租户刚建好、一个项目都没有时，`GET /v1/projects` 拿到的角色集合也是空的——
 * 但它的正确答案是"空列表"，不是 `403`。
 * 把一个空集合报成"无权访问"会让新租户的第一屏永远是报错。
 *
 * 所以自举口子覆盖 `project:create`（建）与 `project:read`（看）两个权限点。
 *
 * ## 为什么不是"任意用户都能创建第一个项目"这么宽
 *
 * 放行的前提是"本租户**零个项目**"——此时租户里没有任何可被夺取的项目、
 * 成员关系或数据。租户一旦有了项目，`countTenantProjects` 立刻大于 0，
 * 放行路径自动关闭。
 *
 * 租户边界仍然由 `ctx.tenant_id` 保证（它来自已校验的凭据，不是请求体）。
 */

import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { PermissionPoint } from "@agentvisor/tenancy";

import { AUDIT_SINK, type AuditSink } from "../../application/audit/audit-sink";
import {
  recordAuthorizationDenied,
  resolvePermissionTarget,
} from "../../application/audit/authorization-audit";
import { AuthorizationService } from "../../application/authorization/authorization.service";
import {
  PROJECT_REPOSITORY,
  type ProjectRepository,
} from "../../application/projects/project.repository";
import type { AuthenticatedRequest } from "../auth/auth.guard";
import { readRequiredPermission } from "./permission";

/** 租户自举覆盖的权限点（RP-15 ④）。 */
const BOOTSTRAP_PERMISSIONS: readonly PermissionPoint[] = ["project:create", "project:read"];

@Injectable()
export class TenantScopeGuard implements CanActivate {
  constructor(
    // 显式 `@Inject`：端口是 `interface`，反射元数据里只剩 `Object`，
    // NestJS 拿它当令牌会失败——所以用端口自带的字符串令牌。
    @Inject(PROJECT_REPOSITORY)
    private readonly projects: ProjectRepository,
    // 判定失败要写审计（RP-12），理由与 `PermissionGuard` 相同。
    @Inject(AUDIT_SINK) private readonly audit: AuditSink,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = readRequiredPermission(context.getHandler());
    if (required === undefined) {
      // 没声明权限点的端点**不放行**（Step 2：fail-closed）。
      throw new PlatformError(
        ERROR_CODES.INTERNAL_ERROR,
        "端点未声明所需权限点，拒绝放行（fail-closed）",
      );
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const auth = request.auth;
    if (auth === undefined) {
      throw new PlatformError(ERROR_CODES.UNAUTHENTICATED, "未认证");
    }

    if (AuthorizationService.hasPermission(auth.ctx, required)) {
      return true;
    }

    // 租户自举（RP-15 ④）：本租户还没有任何项目时，允许创建首个项目 / 看空列表。
    if (BOOTSTRAP_PERMISSIONS.includes(required)) {
      const projectCount = await this.projects.countTenantProjects(auth.ctx);
      if (projectCount === 0) {
        return true;
      }
    }

    // RP-12：判定失败必须留痕。**先写审计再抛错**（不回吞）。
    await recordAuthorizationDenied(this.audit, auth.ctx, {
      required_permission: required,
      role: auth.ctx.roles.join(", "),
      target: resolvePermissionTarget(required, request.params),
      error_code: ERROR_CODES.ROLE_FORBIDDEN,
    });
    throw new PlatformError(ERROR_CODES.ROLE_FORBIDDEN, "角色权限不足", {
      required_action: required,
      role: auth.ctx.roles.join(", "),
    });
  }
}

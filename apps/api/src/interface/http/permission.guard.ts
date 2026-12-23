/**
 * 权限点 Guard（RBAC）。
 *
 * 契约依据：`docs/security/roles-permissions.md` §5.1 Step 3 / §5.2。
 *
 * ## 用法
 *
 * ```typescript
 * @Post("register")
 * @UseGuards(AuthGuard, PermissionGuard)
 * @RequirePermission("agent:register")
 * async register(...) {}
 * ```
 *
 * 权限点**不写在代码里现查**，而是由接口 → 权限点的映射表固定
 * （roles-permissions §5.3）。那个表是唯一真源，本文件只负责"取出并判定"。
 *
 * ## 失败语义
 *
 * Step 3 失败 → `40004 ROLE_FORBIDDEN`（HTTP 403），`details` 必须带
 * `required_action`（必填）与 `role`。
 *
 * > **注意 RP-11**：`40004` 只表达 RBAC 判定失败。
 * > 配额超限用 `40007`（429），限流用 `10006`（429），**不得**复用 `40004`。
 *
 * ## 非 user 主体
 *
 * `agent` / `agent_bootstrap` / `internal` / `platform` **不做** RBAC（RP-03）——
 * 它们的权限来自持有的凭证，而不是项目角色。此时本 Guard 直接放行，
 * 由各自的凭据鉴权路径负责约束（AS-03：bootstrap key 不能用于心跳，反之亦然）。
 */

import { Injectable, type CanActivate, type ExecutionContext, SetMetadata } from "@nestjs/common";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { PermissionPoint } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../application/authorization/authorization.service";
import type { AuthenticatedRequest } from "../auth/auth.guard";

/** 权限点元数据的键。 */
export const PERMISSION_METADATA_KEY = "agentvisor:required-permission";

/** 声明某个端点所需的权限点。 */
export function RequirePermission(permission: PermissionPoint): MethodDecorator {
  return SetMetadata(PERMISSION_METADATA_KEY, permission);
}

@Injectable()
export class PermissionGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    // `ExecutionContext.getHandler()` 的返回类型是 `Function`，没有 `getMetadata` 方法；
    // NestJS 的 `SetMetadata` 走的是 `Reflect.defineMetadata`，所以直接读反射元数据。
    const required = Reflect.getMetadata(PERMISSION_METADATA_KEY, context.getHandler()) as
      PermissionPoint | undefined;
    if (required === undefined) {
      // 没有声明权限点的端点**不放行**：Step 2 说"无映射的接口 → 拒绝（fail-closed）"。
      // 但本 Guard 只挂在显式声明了 `@RequirePermission` 的端点上，
      // 走到这里说明是**用错了 Guard**，属于开发错误，直接抛错而不是放行。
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

    if (!AuthorizationService.hasPermission(auth.ctx, required)) {
      throw new PlatformError(ERROR_CODES.ROLE_FORBIDDEN, "角色权限不足", {
        required_action: required,
        role: auth.ctx.roles.join(", "),
      });
    }
    return true;
  }
}

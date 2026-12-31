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
 * ## 判定失败必须留痕（RP-12 / A-02）
 *
 * 判定失败**先写审计**（`authorization.denied`），**再抛** `40004`。
 * 顺序不能反：反过来的话，审计写失败会被 `40004` 盖住，
 * "有人试了一个越权操作"这件事就静默丢了——那正是 OI-08 记的缺口。
 *
 * 审计写失败**不回吞**：请求失败（不放行），监控看得见。
 *
 * ## 非 user 主体
 *
 * `agent` / `agent_bootstrap` / `internal` / `platform` **不做** RBAC（RP-03）——
 * 它们的权限来自持有的凭证，而不是项目角色。此时本 Guard 直接放行，
 * 由各自的凭据鉴权路径负责约束（AS-03：bootstrap key 不能用于心跳，反之亦然）。
 */

import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import { AUDIT_SINK, type AuditSink } from "../../application/audit/audit-sink";
import {
  recordAuthorizationDenied,
  resolvePermissionTarget,
} from "../../application/audit/authorization-audit";
import { AuthorizationService } from "../../application/authorization/authorization.service";
import type { AuthenticatedRequest } from "../auth/auth.guard";
import { readRequiredPermission } from "./permission";

export { PERMISSION_METADATA_KEY, RequirePermission } from "./permission";

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    // 显式 `@Inject`：`AuditSink` 是**接口**——`import type` 会被擦除，
    // 反射元数据里只剩 `Object`，NestJS 拿它当令牌会失败。
    @Inject(AUDIT_SINK) private readonly audit: AuditSink,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = readRequiredPermission(context.getHandler());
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
      // RP-12：判定失败必须留痕。**先写审计再抛错**——
      // 审计写失败就让它抛出去（不回吞），请求不放行。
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
    return true;
  }
}

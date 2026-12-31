/**
 * 权限点**声明**（元数据键 + 装饰器）。
 *
 * 契约依据：`docs/security/roles-permissions.md` §5.1 Step 3 / §5.3。
 *
 * ## 为什么单独一个文件
 *
 * `PERMISSION_METADATA_KEY` 有**三处**要读：
 *
 *   - `PermissionGuard`（判 `40004`）；
 *   - `TenantScopeGuard`（判 `40004`，多一条租户自举口子）；
 *   - `AuthGuard`（读端点声明的权限点，好让 `authorization.denied` 的
 *     `required_permission` 说得清"要什么权限"）。
 *
 * 前两处住在 `interface/http`，第三处住在 `interface/auth`。若把常量留在
 * `permission.guard.ts`，`auth.guard.ts` 就得 import 它——而
 * `permission.guard.ts` 又 import `auth.guard.ts` 的 `AuthenticatedRequest`，
 * 于是形成**循环依赖**（ESLint 的 `import/no-cycle` 是 error）。
 *
 * 所以这个模块**只**放常量与装饰器，不 import 任何 Guard——
 * 依赖方向永远是「谁都需要它 → 它」，而不是「A 需要 B、B 需要 A」。
 */

import { SetMetadata } from "@nestjs/common";
import type { PermissionPoint } from "@agentvisor/tenancy";

/** 权限点元数据的键。 */
export const PERMISSION_METADATA_KEY = "agentvisor:required-permission";

/** 声明某个端点所需的权限点。 */
export function RequirePermission(permission: PermissionPoint): MethodDecorator {
  return SetMetadata(PERMISSION_METADATA_KEY, permission);
}

/**
 * 读端点声明的权限点。
 *
 * `ExecutionContext.getHandler()` 的返回类型是 `Function`，没有 `getMetadata` 方法；
 * NestJS 的 `SetMetadata` 走的是 `Reflect.defineMetadata`，所以直接读反射元数据。
 */
export function readRequiredPermission(handler: unknown): PermissionPoint | undefined {
  if (typeof handler !== "function") {
    return undefined;
  }
  return Reflect.getMetadata(PERMISSION_METADATA_KEY, handler) as PermissionPoint | undefined;
}

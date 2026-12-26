/**
 * **租户作用域**端点的声明。
 *
 * 契约依据：
 *   - `docs/contracts/api-index.md` §2.1 的 **AI-25**（租户作用域路径形态：
 *     `/v1/projects` 集合根——路径里**没有** `project_id`）；
 *   - `docs/security/auth-security.md` **AS-34**（`user` 主体的项目上下文必填性）
 *     与 §2.2（无 `project_id` 端点的上下文形状）；
 *   - `docs/security/roles-permissions.md` §5.1 Step 1（角色从表里读）。
 *
 * ## 为什么需要单独一个"作用域"概念
 *
 * 平台现有的三种路径形态里，A 类（`/v1/projects/{project_id}/…`）带项目，
 * B 类（`/v1/agents/{agent_id}/…`）与 C 类（`/v1/<资源>/{id}`）不带项目但
 * **服务端能反查归属项目**。
 *
 * 而 `POST /v1/projects` 与 `GET /v1/projects` 既没有项目、也**反查不出来**
 * ——它们本来就是"租户下的项目集合本身"。
 *
 * 这类端点上：
 *
 *   ① `ctx.project_id` 恒为空串 `""`（AS-33 的 fail-closed 约定）；
 *   ② **不做**项目边界校验（`40001`）——没有项目可校验；
 *   ③ 角色集合来自**租户作用域**：该用户在本租户下**全部**项目的成员行并集。
 *
 * ## 为什么角色要"跨项目取并集"
 *
 * RBAC 的真源是 `project_members`（AS-11），而这张表是**项目级**的。
 * 租户作用域的端点没有项目，就只能把用户在本租户里的**所有**成员行并起来——
 * 这与"角色可叠加"（§5.1 Step 1）的语义一致：角色是集合，不是单值。
 *
 * 数据范围仍然由各自的仓储收紧（项目列表只返回本人为成员的项目）。
 *
 * > **规则 RP-15**（租户作用域端点的授权）：
 * > ① 租户作用域端点 = 路径里没有 `project_id` 的**用户主体**端点；
 * > ② `ctx.project_id` 恒为 `""`，不做 `40001` 项目边界校验；
 * > ③ 角色集合 = 用户在本租户下全部项目的成员行角色并集（空集 = 在本租户内无身份）；
 * > ④ **租户自举**：本租户下尚无任何项目时，`POST /v1/projects` **不要求**角色——
 * >    创建者自动成为首个项目的 `project_owner`；租户一旦有了项目，就回到常规 RBAC 判定。
 */

import { SetMetadata } from "@nestjs/common";

/** 租户作用域元数据的键。 */
export const TENANT_SCOPE_METADATA_KEY = "agentvisor:tenant-scope";

/**
 * 声明某个端点是**租户作用域**的（路径里没有 `project_id`）。
 *
 * 端点仍然要写 `@RequirePermission(...)`——权限点判定照常进行，
 * 只是角色集合的来源从"本项目"换成了"本租户"。
 */
export function TenantScope(): MethodDecorator {
  return SetMetadata(TENANT_SCOPE_METADATA_KEY, true);
}

/** 判断某个端点是否声明了租户作用域。 */
export function isTenantScoped(handler: unknown): boolean {
  return Reflect.getMetadata(TENANT_SCOPE_METADATA_KEY, handler as object) === true;
}

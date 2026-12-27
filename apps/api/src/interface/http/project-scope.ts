/**
 * **项目作用域反查** —— C 类路径（路径里没有 `project_id`）的归属解析机制。
 *
 * 契约依据：
 *   - `docs/contracts/api-index.md` AI-02（C 类路径必须反查 `project_id`；
 *     归属校验失败返回 `403 40001 PROJECT_FORBIDDEN`，**不得**因为"找不到"
 *     就返回 404）；
 *   - `docs/conflict-ledger.md` C-32（全局资源保留短路径，服务端反查项目后校验）；
 *   - `docs/domain/tenancy-isolation.md` §3（租户上下文的来源）。
 *
 * ## 为什么这件事必须发生在 **Guard** 里
 *
 * `/v1/tasks/{task_id}` 的路径里没有 `project_id`，但：
 *
 *   ① `user` 主体的角色挂在**项目成员表**上——没有项目就不知道调用方是谁的角色；
 *   ② D1 限流的计数键是项目维度；
 *   ③ 权限点（`task:read` / `task:cancel`）是**项目级**的。
 *
 * 而鉴权（`AuthGuard` → `AuthorizationService.authorize`）发生在**任何业务代码之前**。
 * 如果等到控制器里才反查，权限判定就发生在鉴权**之后**——顺序反了，
 * "越权拿到别人的任务"会先成功再被发现。
 *
 * 所以：Guard 先反查 → 用反查出来的 `project_id` 装配 ctx（含角色）→
 * `PermissionGuard` 再判权限点。
 *
 * ## 反查时项目上下文恒为空串
 *
 * 反查阶段的 `ctx.project_id` 是 `""`——这是 B 类端点的既有约定（CT-51 / C-85）：
 * 没有项目上下文的端点，`project_id` 是**空串**而不是"缺参"。
 * 反查 SQL 只按 `tenant_id` + 资源 id 过滤，不按 `project_id` 过滤，
 * 所以空串不影响正确性。
 *
 * ## 反查不到 ≠ 没权限
 *
 * 反查不到（资源不在本租户视野里）→ `404`（资源不存在）；
 * 反查到了但调用方在归属项目里没有角色 → `403`（无权）。
 * 两者**不能**互相掩盖，这是 AI-02 的硬要求。
 */

import { Injectable, SetMetadata } from "@nestjs/common";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

/** 项目作用域反查器元数据的键。 */
export const PROJECT_SCOPE_RESOLVER_METADATA_KEY = "agentvisor:project-scope-resolver";

/**
 * 项目作用域反查器。
 *
 * 实现方负责把"路径里的资源 id"翻译成"归属项目 id"，
 * 并在资源不存在时抛出**资源专属**的错误码（例如任务的 `30012`）。
 */
export interface ProjectScopeResolver {
  /**
   * 反查归属项目。
   *
   * @param ctx 引导上下文（`project_id` 恒为空串）
   * @param params 路径参数
   * @param query 查询参数（**可选**）——有些归属只能靠查询参数定位
   *   （例如配置端点的 `deployment_id`：智能体可被部署到多个项目，
   *   只有指定了部署才唯一确定归属项目）。
   * @returns 归属项目 id
   * @throws PlatformError 资源不存在时抛资源专属的码
   */
  resolve(
    ctx: RequestContext,
    params: Readonly<Record<string, string | undefined>>,
    query?: Readonly<Record<string, unknown>>,
  ): Promise<string>;
}

/**
 * 声明某个端点的项目作用域**需要反查**。
 *
 * @param token 反查器的注册名（例如 `"task"`）。
 */
export function ResolveProjectScope(token: string): MethodDecorator {
  return SetMetadata(PROJECT_SCOPE_RESOLVER_METADATA_KEY, token);
}

/** 反查器注册表。 */
@Injectable()
export class ProjectScopeResolverRegistry {
  private readonly resolvers = new Map<string, ProjectScopeResolver>();

  /** 注册一个反查器。 */
  register(token: string, resolver: ProjectScopeResolver): void {
    this.resolvers.set(token, resolver);
  }

  /** 是否注册了某个反查器。 */
  has(token: string): boolean {
    return this.resolvers.has(token);
  }

  /**
   * 调某个反查器反查归属项目。
   *
   * @throws PlatformError `50001`——反查器没注册（属于装配错误，不是调用方的错）。
   */
  async resolve(
    token: string,
    ctx: RequestContext,
    params: Readonly<Record<string, string | undefined>>,
    query?: Readonly<Record<string, unknown>>,
  ): Promise<string> {
    const resolver = this.resolvers.get(token);
    if (resolver === undefined) {
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "项目作用域反查器未注册", {
        reason: `反查器 ${token} 未注册`,
      });
    }
    return resolver.resolve(ctx, params, query);
  }
}

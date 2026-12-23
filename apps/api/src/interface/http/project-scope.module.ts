/**
 * 项目作用域反查器的**共享装配**。
 *
 * 契约依据：`docs/contracts/api-index.md` AI-02（C 类路径必须反查 `project_id`）。
 *
 * ## 为什么注册表要是**全局单例**
 *
 * `ProjectScopeResolverRegistry` 有两个使用者，方向相反：
 *
 *   - `AuthGuard`（读）：拿到反查器，把资源归属项目填进 ctx；
 *   - 装配模块（写）：把反查器注册进去（`register("task", …)`）。
 *
 * 如果这两边拿到的是**两个不同的注册表**（比如 Guard 在 `AgentsModule` 里、
 * 注册在 `RuntimeModule` 里，而注册表不是全局的），就会出现这种症状：
 *
 *   - Guard 那边 `scopes.resolve("task", …)` 找不到反查器 → 抛 `50001`；
 *   - 或者更糟：Guard 那边拿到的是**空注册表**，`resolveProjectScope` 直接
 *     返回空串 → ctx 的 `project_id` 为空 → 鉴权落在错误的维度上，
 *     症状是"任务明明有权限却报 403"。
 *
 * 所以它必须 `@Global()`：全进程一个实例，读写两端拿到的是同一个。
 *
 * ## 为什么不用 `useGlobalGuards` 之类的框架机制
 *
 * 反查发生在**鉴权之前**，需要按端点声明（`@ResolveProjectScope("task")`），
 * 是"按路由选解析器"，不是"全局拦截"——框架的全局增强器表达不了这个语义。
 */

import { Global, Module } from "@nestjs/common";

import { ProjectScopeResolverRegistry } from "./project-scope";

@Global()
@Module({
  providers: [ProjectScopeResolverRegistry],
  exports: [ProjectScopeResolverRegistry],
})
export class ProjectScopeModule {}

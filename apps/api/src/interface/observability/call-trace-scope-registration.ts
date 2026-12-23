/**
 * 把调用链归属反查器**注册**进共享注册表。
 *
 * 契约依据：`docs/contracts/api-index.md` AI-02（C 类路径必须反查 `project_id`）。
 *
 * ## 为什么注册要在 `onModuleInit` 里
 *
 * `AuthGuard` 在**第一个请求**到达时就会去注册表里找反查器
 * （`resolve("call_trace", …)`）。注册如果发生在模块**构造**阶段，
 * 而反查器的依赖（仓储）还没装配好，就可能注册了一个半成品；
 * 反之，如果在**请求处理中**注册，又会漏掉第一个请求。
 *
 * `onModuleInit` 正好卡在中间：所有 provider 都已实例化，且早于任何请求。
 *
 * ## 注册表是全局单例
 *
 * `ProjectScopeResolverRegistry` 由 `ProjectScopeModule`（`@Global()`）提供，
 * 全进程一个实例——Guard 读的和这里写的必须是同一个。
 */

import { Injectable, type OnModuleInit } from "@nestjs/common";

import { ProjectScopeResolverRegistry } from "../http/project-scope";
import { CallTraceProjectScopeResolver } from "./call-trace-project-scope";

/** 反查器的注册名（与 `@ResolveProjectScope("call_trace")` 对应）。 */
export const CALL_TRACE_SCOPE_TOKEN = "call_trace";

@Injectable()
export class CallTraceScopeRegistration implements OnModuleInit {
  constructor(
    private readonly registry: ProjectScopeResolverRegistry,
    private readonly resolver: CallTraceProjectScopeResolver,
  ) {}

  onModuleInit(): void {
    this.registry.register(CALL_TRACE_SCOPE_TOKEN, this.resolver);
  }
}

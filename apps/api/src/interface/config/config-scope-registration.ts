/**
 * 把配置端点的归属反查器**注册**进共享注册表。
 *
 * 契约依据：`docs/contracts/api-index.md` AI-02 / §2.1
 * （`putAgentConfig` 的归属反查方式是 `agent_id → agent_deployments.project_id`）。
 *
 * ## 为什么注册要在 `onModuleInit` 里
 *
 * `AuthGuard` 在**第一个请求**到达时就会去注册表里找反查器（`resolve("agent_config", …)`）。
 * 如果注册发生在模块**构造**阶段，而反查器的依赖（仓储）还没装配好，
 * 就可能注册了一个半成品；反之，如果在**请求处理中**注册，又会漏掉第一个请求。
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
import {
  AGENT_CONFIG_SCOPE_TOKEN,
  AgentConfigProjectScopeResolver,
} from "./agent-config-project-scope";

@Injectable()
export class AgentConfigScopeRegistration implements OnModuleInit {
  constructor(
    private readonly registry: ProjectScopeResolverRegistry,
    private readonly resolver: AgentConfigProjectScopeResolver,
  ) {}

  onModuleInit(): void {
    this.registry.register(AGENT_CONFIG_SCOPE_TOKEN, this.resolver);
  }
}

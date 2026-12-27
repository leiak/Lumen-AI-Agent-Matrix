/**
 * 配置模块（接口层）：拉取 / 更新智能体配置。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `getAgentConfig` / `putAgentConfig`；
 *   - `docs/security/secrets-config.md` §1 / §2 / §6；
 *   - `docs/conflict-ledger.md` **C-144**。
 *
 * ## 依赖方向
 *
 * ```text
 * interface/config ──依赖──▶ application/config（端口 + 用例）
 *        │                            │
 *        └──────────────┬─────────────┘
 *                       ▼
 *              infrastructure/config（实现）
 * ```
 *
 * ## 三条装配纪律（与 `RuntimeModule` 一致）
 *
 *   ① 共享装配单例——`PRINCIPAL_RESOLVER` / `AuthorizationService` 来自
 *      `AgentsModule`，`ProjectScopeResolverRegistry` 来自全局的
 *      `ProjectScopeModule`：同一个请求在不同端点上必须被解析成同一个主体、
 *      反查到同一个项目；
 *   ② 依赖方向单一——接口层不 import 任何 `pg`；
 *   ③ 反查器在 `onModuleInit` 里注册（早于任何请求）。
 */

import { Module } from "@nestjs/common";

import { AgentConfigScopeResolver } from "../../application/config/config-scope";
import { GetAgentConfigUseCase } from "../../application/config/config-view.usecase";
import { PutAgentConfigUseCase } from "../../application/config/config-write.usecase";
import { InfrastructureModule } from "../../infrastructure/infrastructure.module";
import { PostgresConfigRepository } from "../../infrastructure/config/postgres-config.repository";
import { AgentsModule } from "../agents/agents.module";
import { ProjectScopeModule } from "../http/project-scope.module";
import { ProjectScopeResolverRegistry } from "../http/project-scope";
import { AgentConfigProjectScopeResolver } from "./agent-config-project-scope";
import { AgentConfigController } from "./config.controller";
import { AgentConfigScopeRegistration } from "./config-scope-registration";

@Module({
  imports: [InfrastructureModule, AgentsModule, ProjectScopeModule],
  controllers: [AgentConfigController],
  providers: [
    // ---- 作用域解析 ----
    {
      provide: AgentConfigScopeResolver,
      useFactory: (repository: PostgresConfigRepository): AgentConfigScopeResolver =>
        new AgentConfigScopeResolver(repository),
      inject: [PostgresConfigRepository],
    },

    // ---- 用例 ----
    {
      provide: GetAgentConfigUseCase,
      useFactory: (
        repository: PostgresConfigRepository,
        scopes: AgentConfigScopeResolver,
      ): GetAgentConfigUseCase => new GetAgentConfigUseCase(repository, scopes),
      inject: [PostgresConfigRepository, AgentConfigScopeResolver],
    },
    {
      provide: PutAgentConfigUseCase,
      useFactory: (
        repository: PostgresConfigRepository,
        scopes: AgentConfigScopeResolver,
        view: GetAgentConfigUseCase,
      ): PutAgentConfigUseCase => new PutAgentConfigUseCase(repository, scopes, view),
      inject: [PostgresConfigRepository, AgentConfigScopeResolver, GetAgentConfigUseCase],
    },

    // ---- 归属反查（AI-02）----
    {
      provide: AgentConfigProjectScopeResolver,
      useFactory: (scopes: AgentConfigScopeResolver): AgentConfigProjectScopeResolver =>
        new AgentConfigProjectScopeResolver(scopes),
      inject: [AgentConfigScopeResolver],
    },
    {
      provide: AgentConfigScopeRegistration,
      useFactory: (
        registry: ProjectScopeResolverRegistry,
        resolver: AgentConfigProjectScopeResolver,
      ): AgentConfigScopeRegistration => new AgentConfigScopeRegistration(registry, resolver),
      inject: [ProjectScopeResolverRegistry, AgentConfigProjectScopeResolver],
    },
  ],
})
export class ConfigModule {}

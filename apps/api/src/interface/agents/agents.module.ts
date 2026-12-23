/**
 * 智能体注册模块（接口层）。
 *
 * 装配 `POST /v1/projects/{project_id}/agents/register` 所需的全部依赖：
 * 认证（PrincipalResolver）、授权（AuthorizationService）、用例（RegisterAgentUseCase）。
 *
 * ## 依赖方向
 *
 * ```text
 * interface/agents  ──依赖──▶  application/*（端口）
 *        │                              │
 *        └──────────────┬───────────────┘
 *                       ▼
 *              infrastructure/*（实现）
 * ```
 *
 * 接口层**只**认识 application 层暴露的端口类型；PostgreSQL 的具体实现
 * 由 `InfrastructureModule` 提供，接口层不 import 任何 `pg` 相关的东西。
 */

import { Module } from "@nestjs/common";
import { loadConfig } from "@agentvisor/config";

import { AuthorizationService } from "../../application/authorization/authorization.service";
import {
  DisableDeploymentUseCase,
  EnableDeploymentUseCase,
} from "../../application/lifecycle/deployment-state.usecase";
import { UpdateDeploymentUseCase } from "../../application/lifecycle/update-deployment.usecase";
import {
  DeprecateVersionUseCase,
  GetVersionUseCase,
  ListVersionsUseCase,
} from "../../application/lifecycle/version-lifecycle.usecase";
import {
  CreateAgentVersionUseCase,
  DeleteAgentUseCase,
  GetAgentUseCase,
  ListProjectAgentsUseCase,
  UpdateAgentUseCase,
} from "../../application/catalog/agent-catalog.usecase";
import { RegisterAgentUseCase } from "../../application/registration/register-agent.usecase";
import { AgentKeyPrincipalResolver } from "../../infrastructure/identity/agent-key-principal.resolver";
import { CredentialPrincipalResolver } from "../../infrastructure/identity/credential-principal.resolver";
import { JwtPrincipalResolver } from "../../infrastructure/identity/jwt-principal.resolver";
import { AUTH_PEPPER, InfrastructureModule } from "../../infrastructure/infrastructure.module";
import { PostgresAuditSink } from "../../infrastructure/audit/postgres-audit-sink";
import { Argon2AgentKeyIssuer } from "../../infrastructure/credentials/agent-key-issuer";
import { PostgresInboundCredentialStore } from "../../infrastructure/identity/postgres-inbound-credential.store";
import { PostgresAuthorizationRepository } from "../../infrastructure/authorization/postgres-authorization.repository";
import { PostgresAgentCatalogRepository } from "../../infrastructure/catalog/postgres-agent-catalog.repository";
import { PostgresDeploymentRepository } from "../../infrastructure/lifecycle/postgres-deployment.repository";
import { PostgresVersionLifecycleRepository } from "../../infrastructure/lifecycle/postgres-version-lifecycle.repository";
import { PostgresIdempotencyStore } from "../../infrastructure/registration/postgres-idempotency.store";
import { PostgresRegistrationRepository } from "../../infrastructure/registration/postgres-registration.repository";
import { HttpHealthProber } from "@agentvisor/health/infrastructure";
import { AuthGuard } from "../auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../auth/principal-resolver";
import { PermissionGuard } from "../http/permission.guard";
import { AgentCatalogController } from "./agent-catalog.controller";
import { DeploymentController } from "./deployment.controller";
import { DeploymentStateController } from "./deployment-state.controller";
import { RegisterAgentController } from "./register-agent.controller";
import { VersionLifecycleController } from "./version-lifecycle.controller";

/**
 * `Idempotency-Key` 的幂等窗口：**24 小时**（api-index AI-10）。
 *
 * 这是**契约常量**而不是环境变量——窗口长度是契约的一部分，
 * 允许部署方随意调长会让"重放旧请求"的语义变得不可预期。
 */
const IDEMPOTENCY_WINDOW_SECONDS = 86_400;

@Module({
  imports: [InfrastructureModule],
  controllers: [
    RegisterAgentController,
    AgentCatalogController,
    VersionLifecycleController,
    DeploymentController,
    DeploymentStateController,
  ],
  providers: [
    // ---- 认证 ----
    {
      provide: JwtPrincipalResolver,
      useFactory: (): JwtPrincipalResolver => {
        const config = loadConfig();
        if (!config.ok) {
          throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
        }
        return new JwtPrincipalResolver({
          issuer: config.env.AUTH_OIDC_ISSUER,
          audience: config.env.AUTH_OIDC_AUDIENCE,
          clockToleranceSeconds: config.env.AUTH_SIGNATURE_WINDOW_SEC,
          jwksUrl: config.env.AUTH_OIDC_JWKS_URL,
        });
      },
    },
    {
      provide: AgentKeyPrincipalResolver,
      useFactory: (
        store: PostgresInboundCredentialStore,
        pepper: string,
      ): AgentKeyPrincipalResolver => new AgentKeyPrincipalResolver(store, { pepper }),
      inject: [PostgresInboundCredentialStore, AUTH_PEPPER],
    },
    {
      provide: PRINCIPAL_RESOLVER,
      useFactory: (
        jwt: JwtPrincipalResolver,
        agentKey: AgentKeyPrincipalResolver,
      ): CredentialPrincipalResolver => new CredentialPrincipalResolver(jwt, agentKey),
      inject: [JwtPrincipalResolver, AgentKeyPrincipalResolver],
    },

    // ---- 授权 ----
    {
      provide: AuthorizationService,
      useFactory: (repository: PostgresAuthorizationRepository): AuthorizationService =>
        new AuthorizationService(repository),
      inject: [PostgresAuthorizationRepository],
    },
    AuthGuard,
    PermissionGuard,

    // ---- 用例 ----
    {
      provide: RegisterAgentUseCase,
      useFactory: (
        repository: PostgresRegistrationRepository,
        idempotencyStore: PostgresIdempotencyStore,
        credentialIssuer: Argon2AgentKeyIssuer,
        prober: HttpHealthProber,
        audit: PostgresAuditSink,
      ): RegisterAgentUseCase => {
        const config = loadConfig();
        if (!config.ok) {
          throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
        }
        return new RegisterAgentUseCase(
          repository,
          idempotencyStore,
          credentialIssuer,
          prober,
          audit,
          {
            credentialTtlSeconds: config.env.AUTH_AGENT_KEY_TTL_SEC,
            idempotencyTtlSeconds: IDEMPOTENCY_WINDOW_SECONDS,
            probeTimeoutMs: config.env.PLATFORM_HEALTH_PROBE_TIMEOUT_MS,
          },
        );
      },
      inject: [
        PostgresRegistrationRepository,
        PostgresIdempotencyStore,
        Argon2AgentKeyIssuer,
        HttpHealthProber,
        PostgresAuditSink,
      ],
    },

    // ---- 版本生命周期 ----
    {
      provide: ListVersionsUseCase,
      useFactory: (
        repository: PostgresVersionLifecycleRepository,
        audit: PostgresAuditSink,
      ): ListVersionsUseCase => new ListVersionsUseCase(repository, audit),
      inject: [PostgresVersionLifecycleRepository, PostgresAuditSink],
    },
    {
      provide: GetVersionUseCase,
      useFactory: (
        repository: PostgresVersionLifecycleRepository,
        audit: PostgresAuditSink,
      ): GetVersionUseCase => new GetVersionUseCase(repository, audit),
      inject: [PostgresVersionLifecycleRepository, PostgresAuditSink],
    },
    {
      provide: DeprecateVersionUseCase,
      useFactory: (
        repository: PostgresVersionLifecycleRepository,
        audit: PostgresAuditSink,
      ): DeprecateVersionUseCase => new DeprecateVersionUseCase(repository, audit),
      inject: [PostgresVersionLifecycleRepository, PostgresAuditSink],
    },

    // ---- 智能体目录 ----
    {
      provide: ListProjectAgentsUseCase,
      useFactory: (repository: PostgresAgentCatalogRepository): ListProjectAgentsUseCase =>
        new ListProjectAgentsUseCase(repository),
      inject: [PostgresAgentCatalogRepository],
    },
    {
      provide: GetAgentUseCase,
      useFactory: (repository: PostgresAgentCatalogRepository): GetAgentUseCase =>
        new GetAgentUseCase(repository),
      inject: [PostgresAgentCatalogRepository],
    },
    {
      provide: UpdateAgentUseCase,
      useFactory: (
        repository: PostgresAgentCatalogRepository,
        audit: PostgresAuditSink,
      ): UpdateAgentUseCase => new UpdateAgentUseCase(repository, audit),
      inject: [PostgresAgentCatalogRepository, PostgresAuditSink],
    },
    {
      provide: DeleteAgentUseCase,
      useFactory: (
        repository: PostgresAgentCatalogRepository,
        audit: PostgresAuditSink,
      ): DeleteAgentUseCase => new DeleteAgentUseCase(repository, audit),
      inject: [PostgresAgentCatalogRepository, PostgresAuditSink],
    },
    {
      provide: CreateAgentVersionUseCase,
      useFactory: (repository: PostgresAgentCatalogRepository): CreateAgentVersionUseCase =>
        new CreateAgentVersionUseCase(repository),
      inject: [PostgresAgentCatalogRepository],
    },

    // ---- 部署参数 ----
    {
      provide: UpdateDeploymentUseCase,
      useFactory: (
        repository: PostgresDeploymentRepository,
        audit: PostgresAuditSink,
      ): UpdateDeploymentUseCase => new UpdateDeploymentUseCase(repository, audit),
      inject: [PostgresDeploymentRepository, PostgresAuditSink],
    },

    // ---- 部署期望态迁移 ----
    {
      provide: EnableDeploymentUseCase,
      useFactory: (
        repository: PostgresDeploymentRepository,
        audit: PostgresAuditSink,
      ): EnableDeploymentUseCase => new EnableDeploymentUseCase(repository, audit),
      inject: [PostgresDeploymentRepository, PostgresAuditSink],
    },
    {
      provide: DisableDeploymentUseCase,
      useFactory: (
        repository: PostgresDeploymentRepository,
        audit: PostgresAuditSink,
      ): DisableDeploymentUseCase => new DisableDeploymentUseCase(repository, audit),
      inject: [PostgresDeploymentRepository, PostgresAuditSink],
    },
  ],
  exports: [
    // 认证 / 授权原语是**共享**装配：凭证模块（`CredentialsModule`）也用同一套，
    // 避免出现两套 PrincipalResolver（那会让同一个请求在不同端点上被解析成不同主体）。
    PRINCIPAL_RESOLVER,
    AuthGuard,
    PermissionGuard,
    AuthorizationService,
  ],
})
export class AgentsModule {}

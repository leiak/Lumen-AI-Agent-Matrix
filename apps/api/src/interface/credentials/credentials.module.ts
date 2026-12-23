/**
 * 凭证模块（接口层）。
 *
 * 装配**跨方向统一**的凭证端点所需的全部依赖：
 * 认证（PrincipalResolver）、授权（AuthorizationService）、
 * 入向仓储（`PostgresInboundCredentialRepository`）、出向仓储（`PostgresOutboundCredentialRepository`）、
 * 凭证目录（`PostgresCredentialDirectory`）、心跳来源（`PostgresAgentHeartbeatSource`）、
 * 信封加密（`SecretCipher`）、密钥签发（`Argon2AgentKeyIssuer` / `RandomOutboundKeyIssuer`）、
 * 审计（`AuditSink`）。
 *
 * ## 为什么单独一个模块
 *
 * 凭证端点的路径在智能体之下（`.../agents/{agent_id}/credentials`），
 * 但它的**装配依赖**与智能体注册链路几乎没有交集：注册要探针与幂等存储，
 * 凭证要 KMS 与信封加密。放在一起会让任何一个新增依赖都牵动另一个。
 *
 * ## 依赖方向
 *
 * ```text
 * interface/credentials ──依赖──▶ application/credentials（端口）
 *        │                              │
 *        └──────────────┬───────────────┘
 *                       ▼
 *              infrastructure/credentials（实现）
 * ```
 *
 * 接口层**只**认识 application 层暴露的端口类型；PostgreSQL 与 Vault 的具体实现
 * 由 `InfrastructureModule` 提供，接口层不 import 任何 `pg` / `fetch` 相关的东西。
 *
 * ## 装配顺序：先方向内的用例，再跨方向的门面
 *
 * 门面（`credential.usecase.ts`）依赖两个方向的用例，**不**依赖它们的实现细节；
 * 门面只认识"行为接口"。所以装配是两层：
 *
 * ```text
 * 入向用例 ┐
 *         ├─▶ 门面用例（Create / Rotate / Revoke / List）─▶ CredentialController
 * 出向用例 ┘
 * ```
 *
 * ## 双活窗口倍数来自配置
 *
 * 入向轮换的双活窗口 = `AUTH_CREDENTIAL_GRACE_MULTIPLIER` × `heartbeat_interval_sec`
 * （AS-21）。倍数**不硬编码**在用例里，由这里从配置注入。
 *
 * ## 认证原语来自 AgentsModule
 *
 * `PRINCIPAL_RESOLVER` / `AuthGuard` / `PermissionGuard` / `AuthorizationService`
 * 是**共享**的认证授权装配，放在 `AgentsModule` 里并由它导出，
 * 两个模块各用各的、但**用的是同一套**——避免出现两套 PrincipalResolver
 * （那会让"同一个请求在不同端点上被解析成不同主体"）。
 */

import { Module } from "@nestjs/common";
import { loadConfig } from "@agentvisor/config";

import type { SecretCipher } from "../../application/credentials/secret-cipher";
import {
  CreateOutboundCredentialUseCase,
  RevokeOutboundCredentialUseCase,
  RotateOutboundCredentialUseCase,
} from "../../application/credentials/outbound-credential.usecase";
import {
  CreateInboundCredentialUseCase,
  RevokeInboundCredentialUseCase,
  RotateInboundCredentialUseCase,
} from "../../application/credentials/inbound-credential.usecase";
import {
  CreateBootstrapCredentialUseCase,
  ListBootstrapCredentialsUseCase,
  RevokeBootstrapCredentialUseCase,
} from "../../application/credentials/bootstrap-credential.usecase";
import {
  CreateCredentialUseCase,
  ListCredentialsUseCase,
  RevokeCredentialUseCase,
  RotateCredentialUseCase,
} from "../../application/credentials/credential.usecase";
import { PostgresAuditSink } from "../../infrastructure/audit/postgres-audit-sink";
import { Argon2AgentKeyIssuer } from "../../infrastructure/credentials/agent-key-issuer";
import { Argon2BootstrapKeyIssuer } from "../../infrastructure/credentials/bootstrap-key-issuer";
import { PostgresAgentHeartbeatSource } from "../../infrastructure/credentials/postgres-agent-heartbeat-source";
import { PostgresBootstrapCredentialRepository } from "../../infrastructure/credentials/postgres-bootstrap-credential.repository";
import { PostgresCredentialDirectory } from "../../infrastructure/credentials/postgres-credential-directory";
import { PostgresInboundCredentialRepository } from "../../infrastructure/credentials/postgres-inbound-credential.repository";
import { PostgresOutboundCredentialRepository } from "../../infrastructure/credentials/postgres-outbound-credential.repository";
import { RandomOutboundKeyIssuer } from "../../infrastructure/credentials/random-outbound-key-issuer";
import { InfrastructureModule, SECRET_CIPHER } from "../../infrastructure/infrastructure.module";
import { AgentsModule } from "../agents/agents.module";
import { BootstrapCredentialController } from "./bootstrap-credential.controller";
import { CredentialController } from "./credential.controller";

/**
 * 读取双活窗口倍数。
 *
 * **fail fast（CF-02）**：配置缺失 / 非法就在模块初始化时炸，
 * 而不是等到有人点"轮换"才炸。
 */
function requireGraceMultiplier(): number {
  const config = loadConfig();
  if (!config.ok) {
    throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
  }
  const multiplier = config.env.AUTH_CREDENTIAL_GRACE_MULTIPLIER;
  if (!Number.isInteger(multiplier) || multiplier < 1) {
    throw new Error(
      "AUTH_CREDENTIAL_GRACE_MULTIPLIER 必须是 ≥ 1 的整数（见 docs/operations/config-env.md §9）",
    );
  }
  return multiplier;
}

/**
 * 读取自举凭证的有效期上限。
 *
 * **fail fast（CF-02）**：与双活窗口倍数同理——配置缺失 / 非法就在模块初始化时炸，
 * 而不是等到有人点"签发自举凭证"才炸。
 */
function requireBootstrapTtlSeconds(): number {
  const config = loadConfig();
  if (!config.ok) {
    throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
  }
  const ttl = config.env.AUTH_BOOTSTRAP_KEY_TTL_SEC;
  if (!Number.isInteger(ttl) || ttl < 1) {
    throw new Error(
      "AUTH_BOOTSTRAP_KEY_TTL_SEC 必须是 ≥ 1 的整数（见 docs/operations/config-env.md §9）",
    );
  }
  return ttl;
}

@Module({
  imports: [InfrastructureModule, AgentsModule],
  controllers: [CredentialController, BootstrapCredentialController],
  providers: [
    // ---- 入向用例 ----
    {
      provide: CreateInboundCredentialUseCase,
      useFactory: (
        repository: PostgresInboundCredentialRepository,
        issuer: Argon2AgentKeyIssuer,
        audit: PostgresAuditSink,
      ): CreateInboundCredentialUseCase =>
        new CreateInboundCredentialUseCase(repository, issuer, audit),
      inject: [PostgresInboundCredentialRepository, Argon2AgentKeyIssuer, PostgresAuditSink],
    },
    {
      provide: RotateInboundCredentialUseCase,
      useFactory: (
        repository: PostgresInboundCredentialRepository,
        issuer: Argon2AgentKeyIssuer,
        heartbeat: PostgresAgentHeartbeatSource,
        audit: PostgresAuditSink,
      ): RotateInboundCredentialUseCase =>
        new RotateInboundCredentialUseCase(repository, issuer, heartbeat, audit, {
          graceMultiplier: requireGraceMultiplier(),
        }),
      inject: [
        PostgresInboundCredentialRepository,
        Argon2AgentKeyIssuer,
        PostgresAgentHeartbeatSource,
        PostgresAuditSink,
      ],
    },
    {
      provide: RevokeInboundCredentialUseCase,
      useFactory: (
        repository: PostgresInboundCredentialRepository,
        audit: PostgresAuditSink,
      ): RevokeInboundCredentialUseCase => new RevokeInboundCredentialUseCase(repository, audit),
      inject: [PostgresInboundCredentialRepository, PostgresAuditSink],
    },

    // ---- 出向用例 ----
    {
      provide: CreateOutboundCredentialUseCase,
      useFactory: (
        repository: PostgresOutboundCredentialRepository,
        cipher: SecretCipher,
        issuer: RandomOutboundKeyIssuer,
        audit: PostgresAuditSink,
      ): CreateOutboundCredentialUseCase =>
        new CreateOutboundCredentialUseCase(repository, cipher, issuer, audit),
      inject: [
        PostgresOutboundCredentialRepository,
        SECRET_CIPHER,
        RandomOutboundKeyIssuer,
        PostgresAuditSink,
      ],
    },
    {
      provide: RotateOutboundCredentialUseCase,
      useFactory: (
        repository: PostgresOutboundCredentialRepository,
        cipher: SecretCipher,
        issuer: RandomOutboundKeyIssuer,
        audit: PostgresAuditSink,
      ): RotateOutboundCredentialUseCase =>
        new RotateOutboundCredentialUseCase(repository, cipher, issuer, audit),
      inject: [
        PostgresOutboundCredentialRepository,
        SECRET_CIPHER,
        RandomOutboundKeyIssuer,
        PostgresAuditSink,
      ],
    },
    {
      provide: RevokeOutboundCredentialUseCase,
      useFactory: (
        repository: PostgresOutboundCredentialRepository,
        audit: PostgresAuditSink,
      ): RevokeOutboundCredentialUseCase => new RevokeOutboundCredentialUseCase(repository, audit),
      inject: [PostgresOutboundCredentialRepository, PostgresAuditSink],
    },

    // ---- 跨方向门面 ----
    {
      provide: ListCredentialsUseCase,
      useFactory: (directory: PostgresCredentialDirectory): ListCredentialsUseCase =>
        new ListCredentialsUseCase(directory),
      inject: [PostgresCredentialDirectory],
    },
    {
      provide: CreateCredentialUseCase,
      useFactory: (
        inbound: CreateInboundCredentialUseCase,
        outbound: CreateOutboundCredentialUseCase,
      ): CreateCredentialUseCase => new CreateCredentialUseCase(inbound, outbound),
      inject: [CreateInboundCredentialUseCase, CreateOutboundCredentialUseCase],
    },
    {
      provide: RotateCredentialUseCase,
      useFactory: (
        directory: PostgresCredentialDirectory,
        inbound: RotateInboundCredentialUseCase,
        outbound: RotateOutboundCredentialUseCase,
      ): RotateCredentialUseCase => new RotateCredentialUseCase(directory, inbound, outbound),
      inject: [
        PostgresCredentialDirectory,
        RotateInboundCredentialUseCase,
        RotateOutboundCredentialUseCase,
      ],
    },
    {
      provide: RevokeCredentialUseCase,
      useFactory: (
        directory: PostgresCredentialDirectory,
        inbound: RevokeInboundCredentialUseCase,
        outbound: RevokeOutboundCredentialUseCase,
      ): RevokeCredentialUseCase => new RevokeCredentialUseCase(directory, inbound, outbound),
      inject: [
        PostgresCredentialDirectory,
        RevokeInboundCredentialUseCase,
        RevokeOutboundCredentialUseCase,
      ],
    },

    // ---- 自举凭证（bootstrap）----
    // 有效期上限来自 `AUTH_BOOTSTRAP_KEY_TTL_SEC`（AS-30），不硬编码。
    {
      provide: CreateBootstrapCredentialUseCase,
      useFactory: (
        repository: PostgresBootstrapCredentialRepository,
        issuer: Argon2BootstrapKeyIssuer,
        audit: PostgresAuditSink,
      ): CreateBootstrapCredentialUseCase =>
        new CreateBootstrapCredentialUseCase(repository, issuer, audit, {
          maxTtlSeconds: requireBootstrapTtlSeconds(),
        }),
      inject: [PostgresBootstrapCredentialRepository, Argon2BootstrapKeyIssuer, PostgresAuditSink],
    },
    {
      provide: ListBootstrapCredentialsUseCase,
      useFactory: (
        repository: PostgresBootstrapCredentialRepository,
      ): ListBootstrapCredentialsUseCase => new ListBootstrapCredentialsUseCase(repository),
      inject: [PostgresBootstrapCredentialRepository],
    },
    {
      provide: RevokeBootstrapCredentialUseCase,
      useFactory: (
        repository: PostgresBootstrapCredentialRepository,
        audit: PostgresAuditSink,
      ): RevokeBootstrapCredentialUseCase =>
        new RevokeBootstrapCredentialUseCase(repository, audit),
      inject: [PostgresBootstrapCredentialRepository, PostgresAuditSink],
    },
  ],
})
export class CredentialsModule {}

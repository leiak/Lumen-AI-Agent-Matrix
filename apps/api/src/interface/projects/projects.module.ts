/**
 * 项目模块（接口层）：项目 / 环境 / 成员三个切片的十二个端点。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `createProject` / `listProjects` /
 *     `getProject` / `updateProject` / `deleteProject` /
 *     `listEnvironments` / `createEnvironment` / `updateEnvironment` /
 *     `deleteEnvironment` / `listMembers` / `upsertMember` / `removeMember`；
 *   - `docs/contracts/api-index.md` §4 第 1 ~ 12 行；
 *   - `docs/security/roles-permissions.md` §3 第 1 ~ 12 行、§4.2 **RP-10**、
 *     **RP-15**（租户作用域端点的授权）。
 *
 * ## 十二个端点
 *
 * | #  | operationId         | 方法 + 路径                                                | 权限点          | 路径类别   |
 * | -- | ------------------- | ---------------------------------------------------------- | --------------- | ---------- |
 * | 1  | `createProject`     | `POST   /v1/projects`                                      | `project:create` | 租户作用域 |
 * | 2  | `listProjects`      | `GET    /v1/projects`                                      | `project:read`   | 租户作用域 |
 * | 3  | `getProject`        | `GET    /v1/projects/{project_id}`                         | `project:read`   | A 类 |
 * | 4  | `updateProject`     | `PATCH  /v1/projects/{project_id}`                         | `project:update` | A 类 |
 * | 5  | `deleteProject`     | `DELETE /v1/projects/{project_id}`                         | `project:delete` | A 类 |
 * | 6  | `listEnvironments`  | `GET    /v1/projects/{project_id}/environments`             | `env:read`       | A 类 |
 * | 7  | `createEnvironment` | `POST   /v1/projects/{project_id}/environments`             | `env:create`     | A 类 |
 * | 8  | `updateEnvironment` | `PATCH  /v1/projects/{project_id}/environments/{env_id}`   | `env:update`     | A 类 |
 * | 9  | `deleteEnvironment` | `DELETE /v1/projects/{project_id}/environments/{env_id}`   | `env:delete`     | A 类 |
 * | 10 | `listMembers`       | `GET    /v1/projects/{project_id}/members`                  | `member:read`    | A 类 |
 * | 11 | `upsertMember`      | `PUT    /v1/projects/{project_id}/members/{user_id}`        | `member:write`   | A 类 |
 * | 12 | `removeMember`      | `DELETE /v1/projects/{project_id}/members/{user_id}`        | `member:delete`  | A 类 |
 *
 * ## 三条装配纪律
 *
 *   ① **共享装配**——`AuthGuard` / `PermissionGuard` / `AuthorizationService`
 *      来自 `AgentsModule`；同一个请求在不同端点上必须被解析成同一个主体；
 *   ② **仓储实现来自 `InfrastructureModule`**——接口层只认端口，
 *      具体 SQL 在 `infrastructure` 里；
 *   ③ **端口用显式令牌**——`ProjectRepository` 是 `interface`，编译期被擦除，
 *      所以 `TenantScopeGuard` 用端口自带的字符串令牌注入。
 */

import { Module } from "@nestjs/common";

import {
  CreateEnvironmentUseCase,
  DeleteEnvironmentUseCase,
  ListEnvironmentsUseCase,
  UpdateEnvironmentUseCase,
} from "../../application/projects/environment.usecase";
import {
  ListMembersUseCase,
  RemoveMemberUseCase,
  UpsertMemberUseCase,
} from "../../application/projects/member.usecase";
import { PROJECT_REPOSITORY } from "../../application/projects/project.repository";
import {
  CreateProjectUseCase,
  DeleteProjectUseCase,
  GetProjectUseCase,
  ListProjectsUseCase,
  UpdateProjectUseCase,
} from "../../application/projects/project.usecase";
import { InfrastructureModule } from "../../infrastructure/infrastructure.module";
import { PostgresAuditSink } from "../../infrastructure/audit/postgres-audit-sink";
import {
  PostgresEnvironmentReferenceCounter,
  PostgresEnvironmentRepository,
} from "../../infrastructure/projects/postgres-environment.repository";
import { PostgresMemberRepository } from "../../infrastructure/projects/postgres-member.repository";
import {
  PostgresPlatformSettingsReader,
  PostgresProjectProvisioner,
  PostgresProjectRepository,
} from "../../infrastructure/projects/postgres-project.repository";
import { AgentsModule } from "../agents/agents.module";
import { TenantScopeGuard } from "../http/tenant-scope.guard";
import { EnvironmentController } from "./environment.controller";
import { MemberController } from "./member.controller";
import { ProjectController } from "./project.controller";

@Module({
  imports: [InfrastructureModule, AgentsModule],
  controllers: [ProjectController, EnvironmentController, MemberController],
  providers: [
    // ---- 端口令牌（`interface` 编译期被擦除，用字符串令牌）----
    {
      provide: PROJECT_REPOSITORY,
      useExisting: PostgresProjectRepository,
    },

    // ---- 租户作用域的权限判定 ----
    // 直接用类作令牌：它的 `@Inject(PROJECT_REPOSITORY)` 由 Nest 解析，
    // 端口令牌再 `useExisting` 到全局的 Postgres 实现。
    TenantScopeGuard,

    // ---- 项目 ----
    {
      provide: CreateProjectUseCase,
      useFactory: (
        provisioner: PostgresProjectProvisioner,
        settings: PostgresPlatformSettingsReader,
        audit: PostgresAuditSink,
      ): CreateProjectUseCase => new CreateProjectUseCase(provisioner, settings, audit),
      inject: [PostgresProjectProvisioner, PostgresPlatformSettingsReader, PostgresAuditSink],
    },
    {
      provide: ListProjectsUseCase,
      useFactory: (projects: PostgresProjectRepository): ListProjectsUseCase =>
        new ListProjectsUseCase(projects),
      inject: [PostgresProjectRepository],
    },
    {
      provide: GetProjectUseCase,
      useFactory: (projects: PostgresProjectRepository): GetProjectUseCase =>
        new GetProjectUseCase(projects),
      inject: [PostgresProjectRepository],
    },
    {
      provide: UpdateProjectUseCase,
      useFactory: (
        projects: PostgresProjectRepository,
        audit: PostgresAuditSink,
      ): UpdateProjectUseCase => new UpdateProjectUseCase(projects, audit),
      inject: [PostgresProjectRepository, PostgresAuditSink],
    },
    {
      provide: DeleteProjectUseCase,
      useFactory: (
        projects: PostgresProjectRepository,
        audit: PostgresAuditSink,
      ): DeleteProjectUseCase => new DeleteProjectUseCase(projects, audit),
      inject: [PostgresProjectRepository, PostgresAuditSink],
    },

    // ---- 环境 ----
    {
      provide: ListEnvironmentsUseCase,
      useFactory: (environments: PostgresEnvironmentRepository): ListEnvironmentsUseCase =>
        new ListEnvironmentsUseCase(environments),
      inject: [PostgresEnvironmentRepository],
    },
    {
      provide: CreateEnvironmentUseCase,
      useFactory: (
        environments: PostgresEnvironmentRepository,
        audit: PostgresAuditSink,
      ): CreateEnvironmentUseCase => new CreateEnvironmentUseCase(environments, audit),
      inject: [PostgresEnvironmentRepository, PostgresAuditSink],
    },
    {
      provide: UpdateEnvironmentUseCase,
      useFactory: (
        environments: PostgresEnvironmentRepository,
        audit: PostgresAuditSink,
      ): UpdateEnvironmentUseCase => new UpdateEnvironmentUseCase(environments, audit),
      inject: [PostgresEnvironmentRepository, PostgresAuditSink],
    },
    {
      provide: DeleteEnvironmentUseCase,
      useFactory: (
        environments: PostgresEnvironmentRepository,
        references: PostgresEnvironmentReferenceCounter,
        audit: PostgresAuditSink,
      ): DeleteEnvironmentUseCase => new DeleteEnvironmentUseCase(environments, references, audit),
      inject: [
        PostgresEnvironmentRepository,
        PostgresEnvironmentReferenceCounter,
        PostgresAuditSink,
      ],
    },

    // ---- 成员 ----
    {
      provide: ListMembersUseCase,
      useFactory: (members: PostgresMemberRepository): ListMembersUseCase =>
        new ListMembersUseCase(members),
      inject: [PostgresMemberRepository],
    },
    {
      provide: UpsertMemberUseCase,
      useFactory: (
        members: PostgresMemberRepository,
        audit: PostgresAuditSink,
      ): UpsertMemberUseCase => new UpsertMemberUseCase(members, audit),
      inject: [PostgresMemberRepository, PostgresAuditSink],
    },
    {
      provide: RemoveMemberUseCase,
      useFactory: (
        members: PostgresMemberRepository,
        audit: PostgresAuditSink,
      ): RemoveMemberUseCase => new RemoveMemberUseCase(members, audit),
      inject: [PostgresMemberRepository, PostgresAuditSink],
    },
  ],
})
export class ProjectsModule {}

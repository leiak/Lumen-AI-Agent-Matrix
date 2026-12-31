/**
 * 项目 / 环境 / 成员端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `createProject` / `listProjects` / `getProject` / `updateProject` /
 *     `deleteProject` / `listEnvironments` / `createEnvironment` /
 *     `updateEnvironment` / `deleteEnvironment` / `listMembers` /
 *     `upsertMember` / `removeMember`；
 *   - C-18：包络字段集恒定 6 项；
 *   - CT-31：入参校验在 Controller 层，非法枚举 / 越界分页 / 未知字段 → `10001`
 *     + `details.field`，**用例不被调用**；
 *   - **RP-15**：租户作用域端点的授权（`ctx.project_id` 恒为空串、角色取租户并集、
 *     租户自举）。
 *
 * 用例编号：TC-PROJ-HTTP-1 ~ TC-PROJ-HTTP-21。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "@agentvisor/protocol";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type {
  CreateProjectInput,
  DeleteProjectResult,
  ListProjectsResult,
  ProjectView,
} from "../../src/application/projects/project.usecase";
import {
  CreateProjectUseCase,
  DeleteProjectUseCase,
  GetProjectUseCase,
  ListProjectsUseCase,
  UpdateProjectUseCase,
} from "../../src/application/projects/project.usecase";
import type {
  CreateEnvironmentInput,
  DeleteEnvironmentResult,
  EnvironmentView,
} from "../../src/application/projects/environment.usecase";
import {
  CreateEnvironmentUseCase,
  DeleteEnvironmentUseCase,
  ListEnvironmentsUseCase,
  UpdateEnvironmentUseCase,
} from "../../src/application/projects/environment.usecase";
import type {
  ListMembersResult,
  MemberView,
  RemoveMemberResult,
} from "../../src/application/projects/member.usecase";
import {
  ListMembersUseCase,
  RemoveMemberUseCase,
  UpsertMemberUseCase,
} from "../../src/application/projects/member.usecase";
import { PROJECT_REPOSITORY } from "../../src/application/projects/project.repository";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { TenantScopeGuard } from "../../src/interface/http/tenant-scope.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { EnvironmentController } from "../../src/interface/projects/environment.controller";
import { MemberController } from "../../src/interface/projects/member.controller";
import { ProjectController } from "../../src/interface/projects/project.controller";
import { FIXTURE, FakeAuditSink, FakeAuthorizationRepository, principal } from "../support/fakes";

const PROJECT_ID = FIXTURE.project_id;
const ENVIRONMENT_ID = FIXTURE.environment_id;
const MEMBER_ID = "mb_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const ENVELOPE_KEYS = ["code", "data", "message", "request_id", "timestamp", "trace_id"];

/** 造一个项目视图。 */
function projectView(overrides: Partial<ProjectView> = {}): ProjectView {
  return {
    id: PROJECT_ID,
    name: "demo",
    display_name: "演示项目",
    description: undefined,
    owner_id: FIXTURE.subject,
    status: "active",
    settings: {},
    created_at: "2026-12-19T08:00:00.000Z",
    updated_at: "2026-12-19T08:00:00.000Z",
    ...overrides,
  };
}

/** 造一个环境视图。 */
function environmentView(overrides: Partial<EnvironmentView> = {}): EnvironmentView {
  return {
    id: ENVIRONMENT_ID,
    project_id: PROJECT_ID,
    name: "dev",
    display_name: "开发",
    is_default: true,
    config: {},
    created_at: "2026-12-19T08:00:00.000Z",
    updated_at: "2026-12-19T08:00:00.000Z",
    ...overrides,
  };
}

/** 造一个成员视图。 */
function memberView(overrides: Partial<MemberView> = {}): MemberView {
  return {
    id: MEMBER_ID,
    project_id: PROJECT_ID,
    user_id: FIXTURE.subject,
    role: "project_owner",
    created_at: "2026-12-19T08:00:00.000Z",
    ...overrides,
  };
}

/** 通用用例桩。 */
class StubUseCase<TCommand, TResult> {
  readonly calls: TCommand[] = [];
  result: TResult | Error = undefined as unknown as TResult;

  async execute(command: TCommand): Promise<TResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 项目仓储端口的桩（只实现自举判定用到的那一个方法）。 */
class StubProjectRepository {
  tenantProjectCount = 0;

  async countTenantProjects(_ctx: RequestContext): Promise<number> {
    return this.tenantProjectCount;
  }
}

describe("项目 / 环境 / 成员端点", () => {
  let app: INestApplication;
  let createProject: StubUseCase<CreateProjectInput, ProjectView>;
  let listProjects: StubUseCase<{ page: number; page_size: number }, ListProjectsResult>;
  let getProject: StubUseCase<{ project_id: string }, ProjectView>;
  let updateProject: StubUseCase<{ project_id: string }, ProjectView>;
  let deleteProject: StubUseCase<{ project_id: string }, DeleteProjectResult>;
  let listEnvironments: StubUseCase<unknown, readonly EnvironmentView[]>;
  let createEnvironment: StubUseCase<CreateEnvironmentInput, EnvironmentView>;
  let updateEnvironment: StubUseCase<{ environment_id: string }, EnvironmentView>;
  let deleteEnvironment: StubUseCase<{ environment_id: string }, DeleteEnvironmentResult>;
  let listMembers: StubUseCase<{ page: number; page_size: number }, ListMembersResult>;
  let upsertMember: StubUseCase<{ user_id: string }, MemberView>;
  let removeMember: StubUseCase<{ user_id: string }, RemoveMemberResult>;
  let projectRepository: StubProjectRepository;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProjectController, EnvironmentController, MemberController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: PROJECT_REPOSITORY, useValue: projectRepository },
        { provide: CreateProjectUseCase, useValue: createProject },
        { provide: ListProjectsUseCase, useValue: listProjects },
        { provide: GetProjectUseCase, useValue: getProject },
        { provide: UpdateProjectUseCase, useValue: updateProject },
        { provide: DeleteProjectUseCase, useValue: deleteProject },
        { provide: ListEnvironmentsUseCase, useValue: listEnvironments },
        { provide: CreateEnvironmentUseCase, useValue: createEnvironment },
        { provide: UpdateEnvironmentUseCase, useValue: updateEnvironment },
        { provide: DeleteEnvironmentUseCase, useValue: deleteEnvironment },
        { provide: ListMembersUseCase, useValue: listMembers },
        { provide: UpsertMemberUseCase, useValue: upsertMember },
        { provide: RemoveMemberUseCase, useValue: removeMember },
        AuthGuard,
        PermissionGuard,
        TenantScopeGuard,
        { provide: AUDIT_SINK, useValue: new FakeAuditSink() },
      ],
    }).compile();

    const instance = moduleRef.createNestApplication();
    instance.useGlobalFilters(new PlatformExceptionFilter());
    const middleware = new RequestMetaMiddleware();
    instance.use((req: Request, res: Response, next: NextFunction) => {
      middleware.use(req, res, next);
    });
    await instance.init();
    return instance;
  };

  beforeEach(async () => {
    createProject = new StubUseCase<CreateProjectInput, ProjectView>();
    createProject.result = projectView();
    listProjects = new StubUseCase<{ page: number; page_size: number }, ListProjectsResult>();
    listProjects.result = {
      items: [projectView()],
      page: 1,
      page_size: 20,
      total: 1,
      has_next: false,
    };
    getProject = new StubUseCase<{ project_id: string }, ProjectView>();
    getProject.result = projectView();
    updateProject = new StubUseCase<{ project_id: string }, ProjectView>();
    updateProject.result = projectView();
    deleteProject = new StubUseCase<{ project_id: string }, DeleteProjectResult>();
    deleteProject.result = { project_id: PROJECT_ID, status: "deleted" };
    listEnvironments = new StubUseCase<unknown, readonly EnvironmentView[]>();
    listEnvironments.result = [environmentView()];
    createEnvironment = new StubUseCase<CreateEnvironmentInput, EnvironmentView>();
    createEnvironment.result = environmentView();
    updateEnvironment = new StubUseCase<{ environment_id: string }, EnvironmentView>();
    updateEnvironment.result = environmentView();
    deleteEnvironment = new StubUseCase<{ environment_id: string }, DeleteEnvironmentResult>();
    deleteEnvironment.result = { id: ENVIRONMENT_ID, project_id: PROJECT_ID };
    listMembers = new StubUseCase<{ page: number; page_size: number }, ListMembersResult>();
    listMembers.result = {
      items: [memberView()],
      page: 1,
      page_size: 20,
      total: 1,
      has_next: false,
    };
    upsertMember = new StubUseCase<{ user_id: string }, MemberView>();
    upsertMember.result = memberView();
    removeMember = new StubUseCase<{ user_id: string }, RemoveMemberResult>();
    removeMember.result = { id: MEMBER_ID, project_id: PROJECT_ID, user_id: FIXTURE.subject };
    projectRepository = new StubProjectRepository();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-PROJ-HTTP-1 ~ 5 项目端点", () => {
    it("TC-PROJ-HTTP-1 POST /v1/projects → 201，包络 6 键", async () => {
      const response = await request(app.getHttpServer())
        .post("/v1/projects")
        .send({ name: "demo" });

      expect(response.status).toBe(201);
      expect(response.body.code).toBe(ERROR_CODES.OK);
      expect(Object.keys(response.body).sort()).toEqual(ENVELOPE_KEYS);
      expect(response.body.data.id).toBe(PROJECT_ID);
      expect(createProject.calls).toHaveLength(1);
      expect(createProject.calls[0]).toEqual({ name: "demo" });
    });

    it("TC-PROJ-HTTP-2 POST /v1/projects 未知字段 → 10001，用例不被调用", async () => {
      const response = await request(app.getHttpServer())
        .post("/v1/projects")
        .send({ name: "demo", owner_id: "usr_x" });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.data).toBeNull();
      expect(createProject.calls).toHaveLength(0);
    });

    it("TC-PROJ-HTTP-3 POST /v1/projects 的 name 不是字符串 → 10001", async () => {
      const response = await request(app.getHttpServer()).post("/v1/projects").send({ name: 123 });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(createProject.calls).toHaveLength(0);
    });

    it("TC-PROJ-HTTP-4 GET /v1/projects → 200，带分页元数据", async () => {
      const response = await request(app.getHttpServer()).get("/v1/projects?page=1&page_size=10");

      expect(response.status).toBe(200);
      expect(Object.keys(response.body).sort()).toEqual(ENVELOPE_KEYS);
      expect(response.body.data.total).toBe(1);
      expect(response.body.data.has_next).toBe(false);
      expect(listProjects.calls[0]).toEqual({ page: 1, page_size: 10 });
    });

    it("TC-PROJ-HTTP-5 GET /v1/projects/{id} → 200，data 是项目", async () => {
      const response = await request(app.getHttpServer()).get(`/v1/projects/${PROJECT_ID}`);

      expect(response.status).toBe(200);
      expect(response.body.data.id).toBe(PROJECT_ID);
      expect(getProject.calls).toEqual([{ project_id: PROJECT_ID }]);
    });

    it("TC-PROJ-HTTP-6 PATCH /v1/projects/{id} → 200，data 是项目", async () => {
      const response = await request(app.getHttpServer())
        .patch(`/v1/projects/${PROJECT_ID}`)
        .send({ description: "新的描述" });

      expect(response.status).toBe(200);
      expect(response.body.data.id).toBe(PROJECT_ID);
      expect(updateProject.calls).toEqual([{ project_id: PROJECT_ID, description: "新的描述" }]);
    });

    it("TC-PROJ-HTTP-7 DELETE /v1/projects/{id} → 200，data 带 project_id 与 status", async () => {
      const response = await request(app.getHttpServer()).delete(`/v1/projects/${PROJECT_ID}`);

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({ project_id: PROJECT_ID, status: "deleted" });
    });
  });

  describe("TC-PROJ-HTTP-8 ~ 10 租户作用域与自举（RP-15）", () => {
    it("TC-PROJ-HTTP-8 租户零项目时，无角色的用户也能创建首个项目", async () => {
      await app.close();
      projectRepository.tenantProjectCount = 0;
      app = await build([]);

      const response = await request(app.getHttpServer())
        .post("/v1/projects")
        .send({ name: "demo" });

      expect(response.status).toBe(201);
      expect(createProject.calls).toHaveLength(1);
    });

    it("TC-PROJ-HTTP-9 租户已有项目时，无角色的用户创建项目 → 403 / 40004", async () => {
      await app.close();
      projectRepository.tenantProjectCount = 3;
      app = await build([]);

      const response = await request(app.getHttpServer())
        .post("/v1/projects")
        .send({ name: "demo" });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(createProject.calls).toHaveLength(0);
    });

    it("TC-PROJ-HTTP-10 租户零项目时，无角色的用户能看到空列表（而不是 403）", async () => {
      await app.close();
      projectRepository.tenantProjectCount = 0;
      app = await build([]);

      const response = await request(app.getHttpServer()).get("/v1/projects");

      expect(response.status).toBe(200);
      expect(listProjects.calls).toHaveLength(1);
    });
  });

  describe("TC-PROJ-HTTP-11 ~ 15 环境端点", () => {
    it("TC-PROJ-HTTP-11 GET .../environments → 200，data.items 是数组", async () => {
      const response = await request(app.getHttpServer()).get(
        `/v1/projects/${PROJECT_ID}/environments`,
      );

      expect(response.status).toBe(200);
      expect(Array.isArray(response.body.data.items)).toBe(true);
      expect(response.body.data.items[0].id).toBe(ENVIRONMENT_ID);
    });

    it("TC-PROJ-HTTP-12 POST .../environments 未知字段 → 10001", async () => {
      const response = await request(app.getHttpServer())
        .post(`/v1/projects/${PROJECT_ID}/environments`)
        .send({ name: "qa", config: { a: 1 } });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(createEnvironment.calls).toHaveLength(0);
    });

    it("TC-PROJ-HTTP-13 POST .../environments → 201", async () => {
      const response = await request(app.getHttpServer())
        .post(`/v1/projects/${PROJECT_ID}/environments`)
        .send({ name: "qa", is_default: true });

      expect(response.status).toBe(201);
      expect(response.body.data.id).toBe(ENVIRONMENT_ID);
      expect(createEnvironment.calls[0]).toEqual({ name: "qa", is_default: true });
    });

    it("TC-PROJ-HTTP-14 PATCH .../environments/{env_id} → 200", async () => {
      const response = await request(app.getHttpServer())
        .patch(`/v1/projects/${PROJECT_ID}/environments/${ENVIRONMENT_ID}`)
        .send({ display_name: "开发" });

      expect(response.status).toBe(200);
      expect(response.body.data.id).toBe(ENVIRONMENT_ID);
      expect(updateEnvironment.calls[0]).toEqual({
        environment_id: ENVIRONMENT_ID,
        display_name: "开发",
      });
    });

    it("TC-PROJ-HTTP-15 DELETE .../environments/{env_id} → 200，data 带 id 与 project_id", async () => {
      const response = await request(app.getHttpServer()).delete(
        `/v1/projects/${PROJECT_ID}/environments/${ENVIRONMENT_ID}`,
      );

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({ id: ENVIRONMENT_ID, project_id: PROJECT_ID });
    });
  });

  describe("TC-PROJ-HTTP-16 ~ 20 成员端点", () => {
    it("TC-PROJ-HTTP-16 GET .../members → 200，带分页元数据", async () => {
      const response = await request(app.getHttpServer()).get(`/v1/projects/${PROJECT_ID}/members`);

      expect(response.status).toBe(200);
      expect(response.body.data.total).toBe(1);
      expect(response.body.data.items[0].user_id).toBe(FIXTURE.subject);
    });

    it("TC-PROJ-HTTP-17 PUT .../members/{user_id} 缺 role → 10001", async () => {
      const response = await request(app.getHttpServer())
        .put(`/v1/projects/${PROJECT_ID}/members/${FIXTURE.subject}`)
        .send({});

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(upsertMember.calls).toHaveLength(0);
    });

    it("TC-PROJ-HTTP-18 PUT .../members/{user_id} 角色不在闭集里 → 10001", async () => {
      const response = await request(app.getHttpServer())
        .put(`/v1/projects/${PROJECT_ID}/members/${FIXTURE.subject}`)
        .send({ role: "root" });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(upsertMember.calls).toHaveLength(0);
    });

    it("TC-PROJ-HTTP-19 PUT .../members/{user_id} → 200，data 是成员", async () => {
      const response = await request(app.getHttpServer())
        .put(`/v1/projects/${PROJECT_ID}/members/${FIXTURE.subject}`)
        .send({ role: "developer" });

      expect(response.status).toBe(200);
      expect(response.body.data.id).toBe(MEMBER_ID);
      expect(upsertMember.calls[0]).toEqual({ user_id: FIXTURE.subject, role: "developer" });
    });

    it("TC-PROJ-HTTP-20 DELETE .../members/{user_id} → 200，data 带 id / project_id / user_id", async () => {
      const response = await request(app.getHttpServer()).delete(
        `/v1/projects/${PROJECT_ID}/members/${FIXTURE.subject}`,
      );

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({
        id: MEMBER_ID,
        project_id: PROJECT_ID,
        user_id: FIXTURE.subject,
      });
    });
  });

  describe("TC-PROJ-HTTP-21 权限点判定", () => {
    it("TC-PROJ-HTTP-21 viewer 不能删项目 → 403 / 40004", async () => {
      await app.close();
      app = await build(["viewer"]);

      const response = await request(app.getHttpServer()).delete(`/v1/projects/${PROJECT_ID}`);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(deleteProject.calls).toHaveLength(0);
    });
  });
});

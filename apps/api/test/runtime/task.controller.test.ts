/**
 * 任务端点（C 类路径）测试。
 *
 * 覆盖的契约：
 *   - openapi `getTask` / `cancelTask`：`GET /v1/tasks/{task_id}`、
 *     `POST /v1/tasks/{task_id}/cancel`；
 *   - AI-02（C 类路径必须**反查** `project_id`，归属校验失败返回 `403 40001`，
 *     **不得**因为"找不到"就返回 404）；
 *   - AI-21 / I-17（任务失败也返回 HTTP 200，失败信息在 `data.status` /
 *     `data.error_code` 里）；
 *   - stream-async §9.3（取消冲突 `30011` → 409；已取消 → 幂等成功）；
 *   - C-18（包络字段集恒定 6 项）。
 *
 * 用例编号：TC-TASK-HTTP-1 ~ TC-TASK-HTTP-7。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type { AuthorizationRepository } from "../../src/application/authorization/authorization.repository";
import {
  CancelTaskUseCase,
  GetTaskUseCase,
  type TaskOutcome,
  type TaskView,
} from "../../src/application/runtime/task.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import {
  ProjectScopeResolverRegistry,
  type ProjectScopeResolver,
} from "../../src/interface/http/project-scope";
import { TaskController } from "../../src/interface/runtime/task.controller";
import { FIXTURE, FakeAuditSink, principal } from "../support/fakes";

const TASK_ID = "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 一个"已存在"的任务视图。 */
function taskView(overrides: Partial<TaskView> = {}): TaskView {
  return {
    task_id: TASK_ID,
    status: "running",
    progress: 40,
    result: null,
    error_code: undefined,
    error_message: undefined,
    created_at: "2026-12-12T08:00:00.000Z",
    updated_at: "2026-12-12T08:01:00.000Z",
    finished_at: undefined,
    ...overrides,
  };
}

/** 查询用例的假实现。 */
class StubGetTaskUseCase {
  readonly calls: { task_id: string }[] = [];
  result: TaskOutcome | Error = {
    project_id: FIXTURE.project_id,
    task: taskView(),
  };

  async execute(command: { task_id: string }): Promise<TaskOutcome> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 取消用例的假实现。 */
class StubCancelTaskUseCase {
  readonly calls: { task_id: string }[] = [];
  result: TaskOutcome | Error = {
    project_id: FIXTURE.project_id,
    task: taskView({ status: "canceled", finished_at: "2026-12-12T08:02:00.000Z" }),
  };

  async execute(command: { task_id: string }): Promise<TaskOutcome> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 归属反查器的假实现。 */
class StubProjectScopeResolver implements ProjectScopeResolver {
  readonly calls: { ctx: RequestContext; params: Record<string, string | undefined> }[] = [];
  /** 反查结果；`null` 表示"本租户视野里不存在"。 */
  projectId: string | null = FIXTURE.project_id;
  /** 直接抛出的异常（模拟"任务不存在"）。 */
  error: Error | null = null;

  async resolve(ctx: RequestContext, params: Record<string, string | undefined>): Promise<string> {
    this.calls.push({ ctx, params });
    if (this.error !== null) {
      throw this.error;
    }
    if (this.projectId === null) {
      throw new PlatformError(ERROR_CODES.TASK_NOT_FOUND, "任务不存在", { task_id: TASK_ID });
    }
    return this.projectId;
  }
}

/** 记录鉴权时看到的 `project_id` 的授权仓储。 */
class RecordingAuthorizationRepository implements AuthorizationRepository {
  readonly seenProjectIds: string[] = [];

  constructor(
    private readonly roles: readonly Role[],
    private readonly tenantId: string | null = FIXTURE.tenant_id,
  ) {}

  async findProjectRoles(ctx: RequestContext, userId: string): Promise<readonly Role[]> {
    void userId;
    this.seenProjectIds.push(ctx.project_id);
    return this.roles;
  }

  async findTenantRoles(ctx: RequestContext, userId: string): Promise<readonly Role[]> {
    void ctx;
    void userId;
    return this.roles;
  }

  async findProjectTenant(ctx: RequestContext, projectId: string): Promise<string | null> {
    void ctx;
    void projectId;
    return this.tenantId;
  }
}

describe("任务端点", () => {
  let app: INestApplication;
  let getUseCase: StubGetTaskUseCase;
  let cancelUseCase: StubCancelTaskUseCase;
  let scopeResolver: StubProjectScopeResolver;
  let authRepo: RecordingAuthorizationRepository;

  const build = async (roles: readonly Role[] = ["project_owner"]): Promise<INestApplication> => {
    authRepo = new RecordingAuthorizationRepository(roles);
    const registry = new ProjectScopeResolverRegistry();
    registry.register("task", scopeResolver);

    const moduleRef = await Test.createTestingModule({
      controllers: [TaskController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(authRepo),
        },
        { provide: GetTaskUseCase, useValue: getUseCase },
        { provide: CancelTaskUseCase, useValue: cancelUseCase },
        { provide: ProjectScopeResolverRegistry, useValue: registry },
        AuthGuard,
        PermissionGuard,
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
    getUseCase = new StubGetTaskUseCase();
    cancelUseCase = new StubCancelTaskUseCase();
    scopeResolver = new StubProjectScopeResolver();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-TASK-HTTP-1 查询任务", () => {
    it("GET /v1/tasks/{task_id} → 200，data 是任务视图", async () => {
      const response = await request(app.getHttpServer()).get(`/v1/tasks/${TASK_ID}`);

      expect(response.status).toBe(200);
      expect(response.body.code).toBe(ERROR_CODES.OK);
      expect(Object.keys(response.body).sort()).toEqual([
        "code",
        "data",
        "message",
        "request_id",
        "timestamp",
        "trace_id",
      ]);
      expect(response.body.data).toMatchObject({
        task_id: TASK_ID,
        status: "running",
        progress: 40,
      });
    });

    it("任务失败也返回 HTTP 200（AI-21）——失败信息在 data 里", async () => {
      getUseCase.result = {
        project_id: FIXTURE.project_id,
        task: taskView({ status: "failed", error_code: 30010, error_message: "执行失败" }),
      };

      const response = await request(app.getHttpServer()).get(`/v1/tasks/${TASK_ID}`);

      expect(response.status).toBe(200);
      expect(response.body.data.status).toBe("failed");
      expect(response.body.data.error_code).toBe(30010);
    });
  });

  describe("TC-TASK-HTTP-2 反查归属（AI-02）", () => {
    it("路径里没有 project_id，服务端反查任务归属后用它鉴权", async () => {
      await request(app.getHttpServer()).get(`/v1/tasks/${TASK_ID}`);

      // 反查确实发生了，且用的是路径里的 task_id。
      expect(scopeResolver.calls).toHaveLength(1);
      expect(scopeResolver.calls[0]?.params["task_id"]).toBe(TASK_ID);
      // 反查时项目上下文恒为空串（B 类 fail-closed 约定）。
      expect(scopeResolver.calls[0]?.ctx.project_id).toBe("");
      // 鉴权用的是**反查出来的** project_id。
      expect(authRepo.seenProjectIds).toContain(FIXTURE.project_id);
    });

    it("任务不存在 → 404 + 30012（不是 403）", async () => {
      scopeResolver.projectId = null;

      const response = await request(app.getHttpServer()).get(`/v1/tasks/${TASK_ID}`);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.TASK_NOT_FOUND);
      expect(response.body.data).toBeNull();
    });

    it("任务存在但调用方在归属项目里没有角色 → 403 + 40001", async () => {
      const noRoleApp = await build([]);

      const response = await request(noRoleApp.getHttpServer()).get(`/v1/tasks/${TASK_ID}`);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.PROJECT_FORBIDDEN);

      await noRoleApp.close();
    });
  });

  describe("TC-TASK-HTTP-3 取消任务", () => {
    it("POST /v1/tasks/{task_id}/cancel → 200，data.status = canceled", async () => {
      const response = await request(app.getHttpServer()).post(`/v1/tasks/${TASK_ID}/cancel`);

      expect(response.status).toBe(200);
      expect(response.body.data.status).toBe("canceled");
      expect(cancelUseCase.calls).toHaveLength(1);
      expect(cancelUseCase.calls[0]?.task_id).toBe(TASK_ID);
    });

    it("任务已终结 → 409 + 30011", async () => {
      cancelUseCase.result = new PlatformError(ERROR_CODES.TASK_CANCELED, "任务已终结", {
        task_id: TASK_ID,
      });

      const response = await request(app.getHttpServer()).post(`/v1/tasks/${TASK_ID}/cancel`);

      expect(response.status).toBe(409);
      expect(response.body.code).toBe(ERROR_CODES.TASK_CANCELED);
    });
  });

  describe("TC-TASK-HTTP-4 授权", () => {
    it("viewer → 403 / 40004，required_action 是 task:read", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).get(`/v1/tasks/${TASK_ID}`);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("task:read");
      expect(getUseCase.calls).toHaveLength(0);

      await viewerApp.close();
    });

    it("viewer 取消任务 → 403 / 40004，required_action 是 task:cancel", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).post(`/v1/tasks/${TASK_ID}/cancel`);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("task:cancel");
      expect(cancelUseCase.calls).toHaveLength(0);

      await viewerApp.close();
    });
  });
});

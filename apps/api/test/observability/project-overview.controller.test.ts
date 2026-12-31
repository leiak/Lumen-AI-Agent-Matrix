/**
 * 项目概览端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `getProjectOverview`：`GET /v1/projects/{project_id}/overview`，
 *     **没有查询参数**（九张指标卡共用一个 UTC 自然日窗口）；
 *   - api-index §4 第 47 行：权限点 `project:overview_read`；
 *   - C-18：包络字段集恒定 6 项。
 *
 * 用例编号：TC-OVERVIEW-HTTP-1 ~ TC-OVERVIEW-HTTP-8。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type { ProjectOverviewView } from "../../src/application/observability/project-overview.usecase";
import { GetProjectOverviewUseCase } from "../../src/application/observability/project-overview.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import {
  PERMISSION_METADATA_KEY,
  PermissionGuard,
} from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { ProjectOverviewController } from "../../src/interface/observability/project-overview.controller";
import { FIXTURE, FakeAuditSink, FakeAuthorizationRepository, principal } from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/overview`;

/** 概览用例的假实现。 */
class StubOverviewUseCase {
  readonly contexts: { project_id: string }[] = [];
  result: ProjectOverviewView | Error = {
    project_name: "智能体平台",
    environment_count: 2,
    agent_count: 5,
    online_count: 3,
    offline_count: 1,
    today_calls: 1200,
    success_rate: 99.75,
    p99_latency_ms: 812,
    alert_count: 2,
    top_errors: [{ code: 50001, count: 7 }],
  };

  async execute(ctx: { project_id: string }): Promise<ProjectOverviewView> {
    this.contexts.push({ project_id: ctx.project_id });
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

describe("项目概览端点", () => {
  let app: INestApplication;
  let useCase: StubOverviewUseCase;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProjectOverviewController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: GetProjectOverviewUseCase, useValue: useCase },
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
    useCase = new StubOverviewUseCase();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("概览", () => {
    it("TC-OVERVIEW-HTTP-1 GET /v1/projects/{project_id}/overview → 200，包络 6 字段", async () => {
      const response = await request(app.getHttpServer()).get(BASE);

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
    });

    it("TC-OVERVIEW-HTTP-2 data 是 openapi `Overview` 的九张指标卡", async () => {
      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.body.data).toMatchObject({
        project_name: "智能体平台",
        environment_count: 2,
        agent_count: 5,
        online_count: 3,
        offline_count: 1,
        today_calls: 1200,
        success_rate: 99.75,
        p99_latency_ms: 812,
        alert_count: 2,
      });
      expect(response.body.data.top_errors).toEqual([{ code: 50001, count: 7 }]);
    });

    it("TC-OVERVIEW-HTTP-3 项目上下文取自路径", async () => {
      await request(app.getHttpServer()).get(BASE);

      expect(useCase.contexts[0]?.project_id).toBe(FIXTURE.project_id);
    });
  });

  describe("没有查询参数", () => {
    it("TC-OVERVIEW-HTTP-4 端点不接受任何查询参数（附加参数被忽略而不是改变口径）", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?range_start=2026-12-01`);

      // 概览没有查询参数：不报 400（它不是过滤条件），但也不会改变统计窗口。
      expect(response.status).toBe(200);
      expect(useCase.contexts).toHaveLength(1);
    });
  });

  describe("权限点", () => {
    it("TC-OVERVIEW-HTTP-5 端点声明的权限点是 project:overview_read", async () => {
      // 权限点元数据挂在**方法函数**上（NestJS 的 SetMetadata 走 descriptor.value），
      // 所以先从原型上取到函数再读元数据。直接写 `ProjectOverviewController.prototype.getProjectOverview`
      // 会触发 @typescript-eslint/unbound-method（方法脱离对象后 this 会被改写）。
      const handler = Object.getOwnPropertyDescriptor(
        ProjectOverviewController.prototype,
        "getProjectOverview",
      )?.value;
      const declared = Reflect.getMetadata(PERMISSION_METADATA_KEY, handler);

      expect(declared).toBe("project:overview_read");
    });
  });

  describe("授权", () => {
    it("TC-OVERVIEW-HTTP-6 不是项目成员（无角色）→ 403 + 40001，且不调用用例", async () => {
      const strangerApp = await build([]);

      const response = await request(strangerApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.PROJECT_FORBIDDEN);
      expect(useCase.contexts).toHaveLength(0);

      await strangerApp.close();
    });

    it("TC-OVERVIEW-HTTP-7 viewer 也能读概览（project:overview_read 授予全部 6 角色）", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);
      expect(response.body.code).toBe(ERROR_CODES.OK);

      await viewerApp.close();
    });
  });

  describe("失败包络", () => {
    it("TC-OVERVIEW-HTTP-8 用例失败 → 非 2xx，包络仍是 6 字段", async () => {
      useCase.result = new PlatformError(ERROR_CODES.INTERNAL_ERROR, "统计失败");

      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.status).toBe(500);
      expect(response.body.code).toBe(ERROR_CODES.INTERNAL_ERROR);
      expect(Object.keys(response.body).sort()).toEqual([
        "code",
        "data",
        "message",
        "request_id",
        "timestamp",
        "trace_id",
      ]);
    });
  });
});

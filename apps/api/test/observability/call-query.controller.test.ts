/**
 * 调用查询端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `listCalls`：`GET /v1/projects/{project_id}/calls`，
 *     查询参数 `agent_id` / `capability` / `result` / `call_kind` /
 *     `range_start` / `range_end` / `page` / `page_size`；
 *   - openapi `getCallTrace`：`GET /v1/calls/{trace_id}`（C 类路径，无 `project_id`）；
 *   - CT-31：入参校验发生在 **Controller 层**（非法枚举 / 越界分页 / 未知参数 →
 *     `10001` + `details.field`，用例**不被调用**）；
 *   - api-index §8 矩阵：`listCalls` → `call:read`；`getCallTrace` → `call:trace_read`；
 *   - C-18（包络字段集恒定 6 项）。
 *
 * 用例编号：TC-CALLQ-HTTP-1 ~ TC-CALLQ-HTTP-9。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "@agentvisor/protocol";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type { AuthorizationRepository } from "../../src/application/authorization/authorization.repository";
import {
  GetCallTraceUseCase,
  ListCallsUseCase,
  type CallTraceView,
  type ListCallsCommand,
  type ListCallsResult,
} from "../../src/application/observability/call-query.usecase";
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
import {
  CallQueryController,
  CallTraceController,
} from "../../src/interface/observability/call-query.controller";
import { FIXTURE, FakeAuditSink, principal } from "../support/fakes";

const TRACE_ID = "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const BASE = `/v1/projects/${FIXTURE.project_id}/calls`;

/** 列表用例的假实现。 */
class StubListCallsUseCase {
  readonly calls: ListCallsCommand[] = [];
  result: ListCallsResult | Error = {
    items: [
      {
        id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        trace_id: TRACE_ID,
        request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
        project_id: FIXTURE.project_id,
        environment_id: FIXTURE.environment_id,
        deployment_id: FIXTURE.deployment_id,
        agent_id: FIXTURE.agent_id,
        version_id: FIXTURE.version_id,
        capability: "review",
        caller_id: FIXTURE.subject,
        call_kind: "invoke",
        result: "success",
        http_status: 200,
        duration_ms: 42,
        hit_weight: 100,
        started_at: "2026-12-19T08:00:00.000Z",
        finished_at: "2026-12-19T08:00:01.000Z",
      },
    ],
    page: 1,
    page_size: 20,
    total: 1,
    has_next: false,
  };

  async execute(command: ListCallsCommand): Promise<ListCallsResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 调用链用例的假实现。 */
class StubGetCallTraceUseCase {
  readonly calls: { trace_id: string }[] = [];
  result: CallTraceView | Error = {
    trace_id: TRACE_ID,
    spans: [
      {
        span_id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        name: "review",
        service: "platform",
        agent_id: FIXTURE.agent_id,
        capability: "review",
        start_time: "2026-12-19T08:00:00.000Z",
        duration_ms: 42,
        status: "success",
      },
    ],
  };

  async execute(command: { trace_id: string }): Promise<CallTraceView> {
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
  projectId: string | null = FIXTURE.project_id;

  async resolve(ctx: RequestContext, params: Record<string, string | undefined>): Promise<string> {
    this.calls.push({ ctx, params });
    if (this.projectId === null) {
      throw new Error("调用链不存在");
    }
    return this.projectId;
  }
}

/** 记录鉴权时看到的 `project_id` 的授权仓储。 */
class RecordingAuthorizationRepository implements AuthorizationRepository {
  readonly seenProjectIds: string[] = [];

  constructor(private readonly roles: readonly Role[]) {}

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
    return FIXTURE.tenant_id;
  }
}

describe("调用查询端点", () => {
  let app: INestApplication;
  let listUseCase: StubListCallsUseCase;
  let traceUseCase: StubGetCallTraceUseCase;
  let scopeResolver: StubProjectScopeResolver;
  let authRepo: RecordingAuthorizationRepository;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    authRepo = new RecordingAuthorizationRepository(roles);
    const registry = new ProjectScopeResolverRegistry();
    registry.register("call_trace", scopeResolver);

    const moduleRef = await Test.createTestingModule({
      controllers: [CallQueryController, CallTraceController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        { provide: AuthorizationService, useValue: new AuthorizationService(authRepo) },
        { provide: ListCallsUseCase, useValue: listUseCase },
        { provide: GetCallTraceUseCase, useValue: traceUseCase },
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
    listUseCase = new StubListCallsUseCase();
    traceUseCase = new StubGetCallTraceUseCase();
    scopeResolver = new StubProjectScopeResolver();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-CALLQ-HTTP-1 列表", () => {
    it("GET /v1/projects/{project_id}/calls → 200，包络 6 字段", async () => {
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
      expect(response.body.data.items).toHaveLength(1);
      expect(response.body.data.page).toBe(1);
      expect(response.body.data.page_size).toBe(20);
      expect(response.body.data.total).toBe(1);
      expect(response.body.data.has_next).toBe(false);
    });

    it("列表项是 openapi CallRecord 形状", async () => {
      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.body.data.items[0]).toMatchObject({
        id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        trace_id: TRACE_ID,
        capability: "review",
        call_kind: "invoke",
        result: "success",
        duration_ms: 42,
        hit_weight: 100,
      });
    });

    it("分页参数透传给用例", async () => {
      await request(app.getHttpServer()).get(`${BASE}?page=3&page_size=5`);

      expect(listUseCase.calls[0]?.page).toBe(3);
      expect(listUseCase.calls[0]?.page_size).toBe(5);
    });

    it("过滤参数透传给用例（枚举按闭集校验）", async () => {
      await request(app.getHttpServer()).get(
        `${BASE}?agent_id=${FIXTURE.agent_id}&capability=review&result=success&call_kind=invoke`,
      );

      expect(listUseCase.calls[0]?.filters).toMatchObject({
        agent_id: FIXTURE.agent_id,
        capability: "review",
        result: "success",
        call_kind: "invoke",
      });
    });
  });

  describe("TC-CALLQ-HTTP-2 入参校验（CT-31）", () => {
    it("非法枚举 → 10001 + details.field，用例不被调用", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?result=nope`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("result");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("page_size 越界 → 10001，用例不被调用", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?page_size=500`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("page_size");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("page 不是正整数 → 10001", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?page=0`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("page");
    });

    it("未知查询参数 → 10001（不静默忽略）", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?status=success`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("status");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("时间范围非法 → 10001", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?range_start=not-a-date`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("range_start");
    });
  });

  describe("TC-CALLQ-HTTP-3 权限", () => {
    it("没有 call:read 权限 → 403 + 40004", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("call:read");

      await viewerApp.close();
    });
  });

  describe("TC-CALLQ-HTTP-4 调用链详情", () => {
    it("GET /v1/calls/{trace_id} → 200，data 是 trace + spans", async () => {
      const response = await request(app.getHttpServer()).get(`/v1/calls/${TRACE_ID}`);

      expect(response.status).toBe(200);
      expect(response.body.data.trace_id).toBe(TRACE_ID);
      expect(response.body.data.spans).toHaveLength(1);
      expect(response.body.data.spans[0].name).toBe("review");
    });

    it("路径里没有 project_id，服务端反查归属后用它鉴权（AI-02）", async () => {
      await request(app.getHttpServer()).get(`/v1/calls/${TRACE_ID}`);

      expect(scopeResolver.calls).toHaveLength(1);
      expect(scopeResolver.calls[0]?.params["trace_id"]).toBe(TRACE_ID);
      expect(scopeResolver.calls[0]?.ctx.project_id).toBe("");
      expect(authRepo.seenProjectIds).toContain(FIXTURE.project_id);
    });

    it("trace_id 格式非法 → 10001", async () => {
      const response = await request(app.getHttpServer()).get("/v1/calls/not-a-trace");

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
    });

    it("没有 call:trace_read 权限 → 403 + 40004", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).get(`/v1/calls/${TRACE_ID}`);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("call:trace_read");

      await viewerApp.close();
    });
  });
});

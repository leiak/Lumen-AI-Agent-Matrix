/**
 * 智能体日志端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `getAgentLogs`：`GET /v1/projects/{project_id}/agents/{agent_id}/logs`，
 *     查询参数 `level`（闭集 4 个）/ `trace_id` / `range_start` / `range_end` /
 *     `page` / `page_size`；
 *   - CT-31：入参校验发生在 **Controller 层**（非法枚举 / 缺参数 / 越界页大小 /
 *     未知参数 → `10001` + `details.field`，用例**不被调用**）；
 *   - api-index §8 矩阵第 43 行：`getAgentLogs` → `agent:log_read`；
 *   - C-17（offset 分页：page 从 1 起）、C-18（包络字段集恒定 6 项）。
 *
 * ## 为什么"未知参数"也要拒
 *
 * 这条端点**不接受** `tenant_id` / `project_id` 作为查询参数：
 * 作用域只能来自 `ctx`。所以未知参数一律拒——调用方**没有**任何办法
 * 把查询指到别的租户去（这是 C-10 / O-24 在 HTTP 表面上的落地形态）。
 *
 * 用例编号：TC-LOG-HTTP-1 ~ TC-LOG-HTTP-11。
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
  GetAgentLogsUseCase,
  type GetAgentLogsCommand,
  type GetAgentLogsResult,
} from "../../src/application/observability/log-query.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { AgentLogController } from "../../src/interface/observability/log-query.controller";
import { FIXTURE, FakeAuditSink, principal } from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/agents/${FIXTURE.agent_id}/logs`;

/** 日志查询用例的假实现。 */
class StubGetAgentLogsUseCase {
  readonly calls: GetAgentLogsCommand[] = [];
  readonly ctxs: RequestContext[] = [];
  result: GetAgentLogsResult | Error = {
    items: [
      {
        timestamp: "2026-12-20T08:30:00.000Z",
        level: "info",
        service: "agentvisor-demo",
        trace_id: "tr_AAA000000000000000000000000",
        agent_id: FIXTURE.agent_id,
        capability: "echo",
        event: "agent.invoke.start",
        message: "处理请求完成",
      },
    ],
    page: 1,
    page_size: 20,
    total: 1,
    has_next: false,
  };

  async execute(command: GetAgentLogsCommand, ctx: RequestContext): Promise<GetAgentLogsResult> {
    this.calls.push(command);
    this.ctxs.push(ctx);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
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

describe("智能体日志端点", () => {
  let app: INestApplication;
  let useCase: StubGetAgentLogsUseCase;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const authRepo = new RecordingAuthorizationRepository(roles);
    const moduleRef = await Test.createTestingModule({
      controllers: [AgentLogController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        { provide: AuthorizationService, useValue: new AuthorizationService(authRepo) },
        { provide: GetAgentLogsUseCase, useValue: useCase },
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
    useCase = new StubGetAgentLogsUseCase();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-LOG-HTTP-1 正常路径", () => {
    it("GET .../logs → 200，包络恒定 6 字段", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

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

    it("data 是分页体（items / page / page_size / total / has_next）", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(response.body.data).toMatchObject({
        page: 1,
        page_size: 20,
        total: 1,
        has_next: false,
      });
      expect(response.body.data.items).toHaveLength(1);
      expect(response.body.data.items[0]).toMatchObject({
        timestamp: "2026-12-20T08:30:00.000Z",
        level: "info",
        service: "agentvisor-demo",
        agent_id: FIXTURE.agent_id,
        message: "处理请求完成",
      });
    });

    it("路径里的 agent_id 与查询参数一起透传给用例", async () => {
      await request(app.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        level: "error",
        trace_id: "tr_AAA",
      });

      expect(useCase.calls[0]?.agent_id).toBe(FIXTURE.agent_id);
      expect(useCase.calls[0]?.level).toBe("error");
      expect(useCase.calls[0]?.trace_id).toBe("tr_AAA");
    });

    it("租户与项目边界来自 ctx，不是入参", async () => {
      await request(app.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(useCase.ctxs[0]?.tenant_id).toBe(FIXTURE.tenant_id);
      expect(useCase.ctxs[0]?.project_id).toBe(FIXTURE.project_id);
    });

    it("page / page_size 缺省为 1 / 20，显式传值时透传", async () => {
      await request(app.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });
      expect(useCase.calls[0]?.page).toBe(1);
      expect(useCase.calls[0]?.page_size).toBe(20);

      await request(app.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        page: "3",
        page_size: "50",
      });
      expect(useCase.calls[1]?.page).toBe(3);
      expect(useCase.calls[1]?.page_size).toBe(50);
    });
  });

  describe("TC-LOG-HTTP-2 入参校验（CT-31）", () => {
    it("缺 range_start → 10001 + details.field=range_start", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("range_start");
      expect(useCase.calls).toHaveLength(0);
    });

    it("缺 range_end → 10001 + details.field=range_end", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
      });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("range_end");
      expect(useCase.calls).toHaveLength(0);
    });

    it("时间戳非法 → 10001 + details.field=range_start", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        range_start: "not-a-date",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("range_start");
      expect(useCase.calls).toHaveLength(0);
    });

    it("level 不在闭集内 → 10001（近似名也不放行）", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        level: "fatal",
      });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("level");
      expect(useCase.calls).toHaveLength(0);
    });

    it("page 不是正整数 → 10001 + details.field=page", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        page: "0",
      });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("page");
      expect(useCase.calls).toHaveLength(0);
    });

    it("page_size 超过 200 → 10001 + details.field=page_size", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        page_size: "500",
      });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("page_size");
      expect(useCase.calls).toHaveLength(0);
    });

    it("未知查询参数 → 10001（不静默忽略）", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        labels: "all",
      });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("labels");
      expect(useCase.calls).toHaveLength(0);
    });

    it("调用方传 tenant_id → 10001（租户过滤只能由服务端注入）", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        tenant_id: FIXTURE.other_tenant_id,
      });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("tenant_id");
      expect(useCase.calls).toHaveLength(0);
    });
  });

  describe("TC-LOG-HTTP-3 权限", () => {
    it("没有 agent:log_read 权限 → 403 + 40004", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("agent:log_read");

      await viewerApp.close();
    });
  });
});

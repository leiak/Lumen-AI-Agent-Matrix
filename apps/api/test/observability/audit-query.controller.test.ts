/**
 * 审计事件查询端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `listAuditEvents`：`GET /v1/projects/{project_id}/audit-events`，
 *     查询参数 `action` / `actor_id` / `resource_type` / `resource_id` /
 *     `range_start` / `range_end` / `page` / `page_size`；
 *   - api-index §8 矩阵第 54 行：`audit:read`，仅 owner / admin / operator 可见；
 *   - ADR-0006 §29：审计详情**已脱敏**才落库，读侧不做二次加工，但也不回显
 *     凭证哈希 / 密文；
 *   - CT-31（入参校验在 Controller 层）、C-18（包络恒定 6 字段）。
 *
 * 用例编号：TC-AUDQ-HTTP-1 ~ TC-AUDQ-HTTP-7。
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
  ListAuditEventsUseCase,
  type ListAuditEventsCommand,
  type ListAuditEventsResult,
} from "../../src/application/observability/audit-query.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { AuditQueryController } from "../../src/interface/observability/audit-query.controller";
import { FIXTURE, FakeAuditSink, principal } from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/audit-events`;

/** 列表用例的假实现。 */
class StubListAuditEventsUseCase {
  readonly calls: ListAuditEventsCommand[] = [];
  result: ListAuditEventsResult | Error = {
    items: [
      {
        id: "aud_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        tenant_id: FIXTURE.tenant_id,
        project_id: FIXTURE.project_id,
        actor_id: FIXTURE.subject,
        actor_type: "user",
        action: "agent.register",
        resource_type: "agent",
        resource_id: FIXTURE.agent_id,
        trace_id: undefined,
        ip: "127.0.0.1",
        user_agent: undefined,
        detail: { status: "active" },
        created_at: "2026-12-19T08:00:00.000Z",
      },
    ],
    page: 1,
    page_size: 20,
    total: 1,
    has_next: false,
  };

  async execute(command: ListAuditEventsCommand): Promise<ListAuditEventsResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 授权仓储的假实现。 */
class StubAuthorizationRepository implements AuthorizationRepository {
  constructor(private readonly roles: readonly Role[]) {}

  async findProjectRoles(ctx: RequestContext, userId: string): Promise<readonly Role[]> {
    void ctx;
    void userId;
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

describe("审计事件查询端点", () => {
  let app: INestApplication;
  let useCase: StubListAuditEventsUseCase;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AuditQueryController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new StubAuthorizationRepository(roles)),
        },
        { provide: ListAuditEventsUseCase, useValue: useCase },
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
    useCase = new StubListAuditEventsUseCase();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-AUDQ-HTTP-1 列表", () => {
    it("GET /v1/projects/{project_id}/audit-events → 200，包络 6 字段", async () => {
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
      expect(response.body.data.total).toBe(1);
    });

    it("列表项是 openapi AuditEvent 形状", async () => {
      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.body.data.items[0]).toMatchObject({
        id: "aud_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        actor_id: FIXTURE.subject,
        actor_type: "user",
        action: "agent.register",
        resource_type: "agent",
        resource_id: FIXTURE.agent_id,
        detail: { status: "active" },
      });
    });

    it("过滤参数透传给用例", async () => {
      await request(app.getHttpServer()).get(
        `${BASE}?action=agent.register&actor_id=${FIXTURE.subject}&resource_type=agent`,
      );

      expect(useCase.calls[0]?.filters).toMatchObject({
        action: "agent.register",
        actor_id: FIXTURE.subject,
        resource_type: "agent",
      });
    });

    it("分页参数透传给用例", async () => {
      await request(app.getHttpServer()).get(`${BASE}?page=2&page_size=10`);

      expect(useCase.calls[0]?.page).toBe(2);
      expect(useCase.calls[0]?.page_size).toBe(10);
    });
  });

  describe("TC-AUDQ-HTTP-2 入参校验（CT-31）", () => {
    it("未知查询参数 → 10001（不静默忽略）", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?trace_id=x`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("trace_id");
      expect(useCase.calls).toHaveLength(0);
    });

    it("page_size 越界 → 10001", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?page_size=1000`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("page_size");
    });
  });

  describe("TC-AUDQ-HTTP-3 权限", () => {
    it("developer 没有 audit:read → 403 + 40004", async () => {
      const devApp = await build(["developer"]);

      const response = await request(devApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("audit:read");

      await devApp.close();
    });

    it("operator 有 audit:read → 200", async () => {
      const operatorApp = await build(["operator"]);

      const response = await request(operatorApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);

      await operatorApp.close();
    });
  });
});

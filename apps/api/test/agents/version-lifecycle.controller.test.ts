/**
 * 版本生命周期端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - api-index §8（端点矩阵 19/21/22 行）：路径、认证主体、权限点；
 *   - CT-31：入参校验发生在 **Controller 层**（`page` / `page_size` 越界 → 10001，
 *     用例**不被调用**）；
 *   - C-18：包络字段集恒定 6 项；
 *   - CT-07：文档与响应引用错误码时用"数字 + 常量名"形式；
 *   - version-compat §6：废弃端点幂等；终态 → `20018 VERSION_STATE_INVALID`（409）。
 *
 * 用例编号：TC-VER-HTTP-1 ~ TC-VER-HTTP-5。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type {
  DeprecateVersionCommand,
  DeprecateVersionResult,
  GetVersionResult,
  ListVersionsCommand,
  ListVersionsResult,
} from "../../src/application/lifecycle/version-lifecycle.usecase";
import {
  DeprecateVersionUseCase,
  GetVersionUseCase,
  ListVersionsUseCase,
} from "../../src/application/lifecycle/version-lifecycle.usecase";
import { VersionLifecycleController } from "../../src/interface/agents/version-lifecycle.controller";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import {
  FIXTURE,
  FakeAuditSink,
  FakeAuthorizationRepository,
  principal,
  versionSummary,
} from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/agents/${FIXTURE.agent_id}/versions`;

/** 列表用例的假实现。 */
class StubListUseCase {
  readonly calls: ListVersionsCommand[] = [];
  result: ListVersionsResult | Error = {
    items: [versionSummary()],
    page: 1,
    page_size: 20,
    total: 1,
    has_next: false,
  };

  async execute(command: ListVersionsCommand): Promise<ListVersionsResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 详情用例的假实现。 */
class StubGetUseCase {
  readonly calls: { agent_id: string; version_id: string }[] = [];
  result: GetVersionResult | Error = {
    version: { ...versionSummary(), manifest: { schema_version: "1.1" }, capabilities: [] },
  };

  async execute(command: { agent_id: string; version_id: string }): Promise<GetVersionResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 废弃用例的假实现。 */
class StubDeprecateUseCase {
  readonly calls: DeprecateVersionCommand[] = [];
  result: DeprecateVersionResult | Error = {
    version_id: FIXTURE.version_id,
    agent_id: FIXTURE.agent_id,
    version: "1.0.0",
    status: "deprecated",
    changed: true,
  };

  async execute(command: DeprecateVersionCommand): Promise<DeprecateVersionResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

describe("版本生命周期端点", () => {
  let app: INestApplication;
  let listUseCase: StubListUseCase;
  let getUseCase: StubGetUseCase;
  let deprecateUseCase: StubDeprecateUseCase;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [VersionLifecycleController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: ListVersionsUseCase, useValue: listUseCase },
        { provide: GetVersionUseCase, useValue: getUseCase },
        { provide: DeprecateVersionUseCase, useValue: deprecateUseCase },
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
    listUseCase = new StubListUseCase();
    getUseCase = new StubGetUseCase();
    deprecateUseCase = new StubDeprecateUseCase();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-VER-HTTP-1 版本列表", () => {
    it("返回 items 与分页元数据，包络字段集恒为 6 项", async () => {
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
      expect(response.body.data.items[0].id).toBe(FIXTURE.version_id);
      expect(response.body.data.items[0].status).toBe("active");
      expect(response.body.data.total).toBe(1);
      expect(response.body.data.has_next).toBe(false);
    });

    it("未定义的字段（changelog / 生命周期日期）整个不出现，而不是 null", async () => {
      const response = await request(app.getHttpServer()).get(BASE);

      const item = response.body.data.items[0];
      expect(Object.keys(item)).not.toContain("changelog");
      expect(Object.keys(item)).not.toContain("deprecate_after");
      expect(Object.keys(item)).not.toContain("retire_after");
    });
  });

  describe("TC-VER-HTTP-2 分页参数校验（CT-31）", () => {
    it("page = 0 → 10001，用例不被调用", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({ page: 0 });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.data).toBeNull();
      expect(response.body.details.field).toBe("page");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("page 非整数 → 10001", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({ page: "abc" });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("page");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("page_size 超过上限 200 → 10001", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({ page_size: 201 });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("page_size");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("合法分页参数被透传给用例", async () => {
      await request(app.getHttpServer()).get(BASE).query({ page: 2, page_size: 50 });

      expect(listUseCase.calls[0]).toMatchObject({ page: 2, page_size: 50 });
    });

    it("不传分页参数 → 用默认值 1 / 20", async () => {
      await request(app.getHttpServer()).get(BASE);

      expect(listUseCase.calls[0]).toMatchObject({ page: 1, page_size: 20 });
    });
  });

  describe("TC-VER-HTTP-3 版本详情", () => {
    it("返回 AgentVersion + manifest + capabilities", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}/${FIXTURE.version_id}`);

      expect(response.status).toBe(200);
      expect(response.body.data.id).toBe(FIXTURE.version_id);
      expect(response.body.data.manifest).toEqual({ schema_version: "1.1" });
      expect(response.body.data.capabilities).toEqual([]);
      expect(getUseCase.calls[0]).toEqual({
        agent_id: FIXTURE.agent_id,
        version_id: FIXTURE.version_id,
      });
    });

    it("版本不存在 → 404 + 10004 NOT_FOUND", async () => {
      getUseCase.result = new PlatformError(ERROR_CODES.NOT_FOUND, "版本不存在");

      const response = await request(app.getHttpServer()).get(`${BASE}/${FIXTURE.version_id}`);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.NOT_FOUND);
      expect(response.body.data).toBeNull();
    });
  });

  describe("TC-VER-HTTP-4 废弃版本", () => {
    it("成功 → 200，data 带 changed", async () => {
      const response = await request(app.getHttpServer()).post(
        `${BASE}/${FIXTURE.version_id}/deprecate`,
      );

      expect(response.status).toBe(200);
      expect(response.body.code).toBe(ERROR_CODES.OK);
      expect(response.body.data.status).toBe("deprecated");
      expect(response.body.data.changed).toBe(true);
      expect(deprecateUseCase.calls[0]).toEqual({
        agent_id: FIXTURE.agent_id,
        version_id: FIXTURE.version_id,
      });
    });

    it("幂等命中 → 200 且 changed = false", async () => {
      deprecateUseCase.result = {
        version_id: FIXTURE.version_id,
        agent_id: FIXTURE.agent_id,
        version: "1.0.0",
        status: "deprecated",
        changed: false,
      };

      const response = await request(app.getHttpServer()).post(
        `${BASE}/${FIXTURE.version_id}/deprecate`,
      );

      expect(response.status).toBe(200);
      expect(response.body.data.changed).toBe(false);
    });

    it("终态版本 → 409 + 20018 VERSION_STATE_INVALID", async () => {
      deprecateUseCase.result = new PlatformError(
        ERROR_CODES.VERSION_STATE_INVALID,
        "版本状态非法，无法废弃",
        {
          current_state: "retired",
          attempted_action: "deprecate",
          allowed_states: ["active", "deprecated"],
        },
      );

      const response = await request(app.getHttpServer()).post(
        `${BASE}/${FIXTURE.version_id}/deprecate`,
      );

      expect(response.status).toBe(409);
      expect(response.body.code).toBe(ERROR_CODES.VERSION_STATE_INVALID);
      expect(response.body.data).toBeNull();
      expect(response.body.details.current_state).toBe("retired");
      expect(response.body.details.allowed_states).toEqual(["active", "deprecated"]);
    });
  });

  describe("TC-VER-HTTP-5 认证与授权", () => {
    it("agent 主体 → 401 / 40002（端点只接受 user）", async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [VersionLifecycleController],
        providers: [
          {
            provide: PRINCIPAL_RESOLVER,
            useValue: { resolve: async () => principal({ principal_type: "agent" }) },
          },
          {
            provide: AuthorizationService,
            useValue: new AuthorizationService(new FakeAuthorizationRepository()),
          },
          { provide: ListVersionsUseCase, useValue: listUseCase },
          { provide: GetVersionUseCase, useValue: getUseCase },
          { provide: DeprecateVersionUseCase, useValue: deprecateUseCase },
          AuthGuard,
          PermissionGuard,
          { provide: AUDIT_SINK, useValue: new FakeAuditSink() },
        ],
      }).compile();
      const agentApp = moduleRef.createNestApplication();
      agentApp.useGlobalFilters(new PlatformExceptionFilter());
      await agentApp.init();

      const response = await request(agentApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
      expect(listUseCase.calls).toHaveLength(0);

      await agentApp.close();
    });

    it("viewer 角色读版本 → 200（只读角色**有** agent:version_read）", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);
      expect(response.body.data.items).toHaveLength(1);

      await viewerApp.close();
    });

    it("viewer 角色废弃版本 → 403，required_action 是 agent:version_deprecate", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).post(
        `${BASE}/${FIXTURE.version_id}/deprecate`,
      );

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("agent:version_deprecate");
      expect(deprecateUseCase.calls).toHaveLength(0);

      await viewerApp.close();
    });
  });
});

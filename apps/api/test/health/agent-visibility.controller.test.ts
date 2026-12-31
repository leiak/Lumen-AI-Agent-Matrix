/**
 * 人工下线 / 重新上线端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `offlineAgent` / `onlineAgent`：
 *     `POST /v1/projects/{project_id}/agents/{agent_id}/offline` 与 `.../online`；
 *   - `docs/engineering/testing/contract-testing.md` §11.7.4（`TC-HEALTH-HTTP-*`）；
 *   - 规则 **CT-50**（人工下线是状态位不是证据行）、**CT-49**（观测态只有裁决器能写）；
 *   - 冲突裁决 **C-84**（人工下线落在状态位上）、**C-92**（期望态下线时观测态冻结）。
 *
 * 用例编号：TC-HEALTH-HTTP-7 ~ TC-HEALTH-HTTP-11。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "@agentvisor/protocol";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type { AgentProjectScopeRepository } from "../../src/application/health/agent-project-scope.repository";
import { AssertAgentInProjectUseCase } from "../../src/application/health/assert-agent-in-project.usecase";
import type {
  ManualVisibilityCommand,
  ManualVisibilityResult,
} from "../../src/application/health/manual-offline.usecase";
import {
  ManualOfflineUseCase,
  ManualOnlineUseCase,
} from "../../src/application/health/manual-offline.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { AgentVisibilityController } from "../../src/interface/health/agent-visibility.controller";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { FIXTURE, FakeAuditSink, principal } from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/agents/${FIXTURE.agent_id}`;

/** 人工下线用例的假实现。 */
class StubOffline {
  readonly commands: ManualVisibilityCommand[] = [];
  readonly contexts: RequestContext[] = [];
  result: ManualVisibilityResult | Error = {
    agent_id: FIXTURE.agent_id,
    offline: true,
    changed: true,
    affected_instances: 2,
  };

  async execute(
    command: ManualVisibilityCommand,
    ctx: RequestContext,
  ): Promise<ManualVisibilityResult> {
    this.commands.push(command);
    this.contexts.push(ctx);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 重新上线用例的假实现。 */
class StubOnline {
  readonly commands: ManualVisibilityCommand[] = [];
  result: ManualVisibilityResult | Error = {
    agent_id: FIXTURE.agent_id,
    offline: false,
    changed: true,
    affected_instances: 2,
  };

  async execute(command: ManualVisibilityCommand): Promise<ManualVisibilityResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 项目存在性查询的假实现。 */
class StubScope implements AgentProjectScopeRepository {
  exists = true;
  readonly queries: { agent_id: string; project_id: string }[] = [];

  async existsInProject(ctx: RequestContext, agentId: string, projectId: string): Promise<boolean> {
    void ctx;
    this.queries.push({ agent_id: agentId, project_id: projectId });
    return this.exists;
  }
}

interface Stubs {
  readonly offline: StubOffline;
  readonly online: StubOnline;
  readonly scope: StubScope;
}

describe("人工下线 / 重新上线端点", () => {
  let app: INestApplication;
  let stubs: Stubs;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AgentVisibilityController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService({
            findProjectRoles: async () => roles,
            findTenantRoles: async () => roles,
            findProjectTenant: async () => FIXTURE.tenant_id,
          }),
        },
        { provide: ManualOfflineUseCase, useValue: stubs.offline },
        { provide: ManualOnlineUseCase, useValue: stubs.online },
        {
          provide: AssertAgentInProjectUseCase,
          useValue: new AssertAgentInProjectUseCase(stubs.scope),
        },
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
    stubs = { offline: new StubOffline(), online: new StubOnline(), scope: new StubScope() };
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-HEALTH-HTTP-7 人工下线成功", () => {
    it("200，data 含 offline=true 与 changed=true", async () => {
      const response = await request(app.getHttpServer()).post(`${BASE}/offline`);

      expect(response.status).toBe(200);
      expect(response.body.code).toBe(ERROR_CODES.OK);
      expect(response.body.data).toMatchObject({
        agent_id: FIXTURE.agent_id,
        offline: true,
        changed: true,
        affected_instances: 2,
      });
      expect(stubs.offline.commands[0]).toMatchObject({ agent_id: FIXTURE.agent_id });
    });

    it("ctx 带项目上下文（项目级端点）", async () => {
      await request(app.getHttpServer()).post(`${BASE}/offline`);

      expect(stubs.offline.contexts[0]?.project_id).toBe(FIXTURE.project_id);
    });
  });

  describe("TC-HEALTH-HTTP-8 人工下线幂等", () => {
    it("标记已置位 → changed=false（目标态幂等 I-19）", async () => {
      stubs.offline.result = {
        agent_id: FIXTURE.agent_id,
        offline: true,
        changed: false,
        affected_instances: 2,
      };

      const response = await request(app.getHttpServer()).post(`${BASE}/offline`);

      expect(response.status).toBe(200);
      expect(response.body.data.changed).toBe(false);
    });
  });

  describe("TC-HEALTH-HTTP-9 重新上线", () => {
    it("200，data 含 offline=false 与 changed=true", async () => {
      const response = await request(app.getHttpServer()).post(`${BASE}/online`);

      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        agent_id: FIXTURE.agent_id,
        offline: false,
        changed: true,
      });
      expect(stubs.online.commands[0]).toMatchObject({ agent_id: FIXTURE.agent_id });
    });
  });

  describe("TC-HEALTH-HTTP-10 agent 不在本项目", () => {
    it("404 + 20013 AGENT_NOT_FOUND，且不调用用例", async () => {
      stubs.scope.exists = false;

      const response = await request(app.getHttpServer()).post(`${BASE}/offline`);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.AGENT_NOT_FOUND);
      expect(stubs.offline.commands).toHaveLength(0);
    });
  });

  describe("TC-HEALTH-HTTP-11 权限点不足", () => {
    it("viewer 调用下线 → 403 + 40004 ROLE_FORBIDDEN", async () => {
      await app.close();
      app = await build(["viewer"]);

      const response = await request(app.getHttpServer()).post(`${BASE}/offline`);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(stubs.offline.commands).toHaveLength(0);
    });
  });
});

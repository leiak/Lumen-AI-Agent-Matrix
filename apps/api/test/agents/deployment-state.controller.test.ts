/**
 * 部署期望态迁移端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `enableDeployment` / `disableDeployment`：
 *     `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/enable`
 *     `POST /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}/disable`
 *   - C-18：包络字段集恒定 6 项；
 *   - api-index §8：权限点 `agent:enable` / `agent:disable`（viewer 无、operator 有）；
 *   - 错误码映射：`20011` → 404、`20012` → 409。
 *
 * 用例编号：TC-DEP-STATE-HTTP-1 ~ TC-DEP-STATE-HTTP-5。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type {
  DeploymentStateCommand,
  DeploymentStateResult,
} from "../../src/application/lifecycle/deployment-state.usecase";
import {
  DisableDeploymentUseCase,
  EnableDeploymentUseCase,
} from "../../src/application/lifecycle/deployment-state.usecase";
import { DeploymentStateController } from "../../src/interface/agents/deployment-state.controller";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { FIXTURE, FakeAuditSink, FakeAuthorizationRepository, principal } from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/agents/${FIXTURE.agent_id}/deployments/${FIXTURE.deployment_id}`;

/** 期望态迁移用例的假实现。 */
class StubUseCase {
  readonly calls: DeploymentStateCommand[] = [];
  result: DeploymentStateResult | Error = {
    deployment_id: FIXTURE.deployment_id,
    agent_id: FIXTURE.agent_id,
    version_id: FIXTURE.version_id,
    status: "enabled",
    changed: true,
  };

  async execute(command: DeploymentStateCommand): Promise<DeploymentStateResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

describe("部署期望态迁移端点", () => {
  let app: INestApplication;
  let enableUseCase: StubUseCase;
  let disableUseCase: StubUseCase;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [DeploymentStateController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: EnableDeploymentUseCase, useValue: enableUseCase },
        { provide: DisableDeploymentUseCase, useValue: disableUseCase },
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
    enableUseCase = new StubUseCase();
    disableUseCase = new StubUseCase();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-DEP-STATE-HTTP-1 启用端点", () => {
    it("POST .../deployments/{deployment_id}/enable → 200，包络 6 键", async () => {
      const response = await request(app.getHttpServer()).post(`${BASE}/enable`);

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
        deployment_id: FIXTURE.deployment_id,
        agent_id: FIXTURE.agent_id,
        version_id: FIXTURE.version_id,
        status: "enabled",
        changed: true,
      });
    });

    it("路径里的 agent_id / deployment_id 原样透传给用例", async () => {
      await request(app.getHttpServer()).post(`${BASE}/enable`);

      expect(enableUseCase.calls).toEqual([
        { agent_id: FIXTURE.agent_id, deployment_id: FIXTURE.deployment_id },
      ]);
    });

    it("幂等命中 → 200 且 changed = false", async () => {
      enableUseCase.result = { ...enableUseCase.result, changed: false };

      const response = await request(app.getHttpServer()).post(`${BASE}/enable`);

      expect(response.status).toBe(200);
      expect(response.body.data.changed).toBe(false);
    });
  });

  describe("TC-DEP-STATE-HTTP-2 禁用端点", () => {
    it("POST .../deployments/{deployment_id}/disable → 200，data.status = disabled", async () => {
      disableUseCase.result = { ...disableUseCase.result, status: "disabled" };

      const response = await request(app.getHttpServer()).post(`${BASE}/disable`);

      expect(response.status).toBe(200);
      expect(response.body.data.status).toBe("disabled");
      expect(disableUseCase.calls).toHaveLength(1);
    });

    it("启用端点不会误触禁用用例（反之亦然）", async () => {
      await request(app.getHttpServer()).post(`${BASE}/disable`);

      expect(enableUseCase.calls).toHaveLength(0);
      expect(disableUseCase.calls).toHaveLength(1);
    });
  });

  describe("TC-DEP-STATE-HTTP-3 失败映射", () => {
    it("部署不存在 → 404 + 20011 DEPLOYMENT_NOT_FOUND", async () => {
      enableUseCase.result = new PlatformError(ERROR_CODES.DEPLOYMENT_NOT_FOUND, "部署不存在");

      const response = await request(app.getHttpServer()).post(`${BASE}/enable`);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.DEPLOYMENT_NOT_FOUND);
      expect(response.body.data).toBeNull();
    });

    it("非法迁移 → 409 + 20012 DEPLOYMENT_STATE_INVALID，details 透传", async () => {
      enableUseCase.result = new PlatformError(
        ERROR_CODES.DEPLOYMENT_STATE_INVALID,
        "部署期望态不允许该迁移",
        { current_state: "draft", attempted_action: "enable", allowed_actions: ["enable"] },
      );

      const response = await request(app.getHttpServer()).post(`${BASE}/enable`);

      expect(response.status).toBe(409);
      expect(response.body.code).toBe(ERROR_CODES.DEPLOYMENT_STATE_INVALID);
      expect(response.body.details).toMatchObject({
        current_state: "draft",
        attempted_action: "enable",
      });
    });

    it("未知异常 → 500 + 50001，且不泄漏原始异常信息", async () => {
      enableUseCase.result = new Error("连接串 postgres://user:pass@host/db 泄漏");

      const response = await request(app.getHttpServer()).post(`${BASE}/enable`);

      expect(response.status).toBe(500);
      expect(response.body.code).toBe(ERROR_CODES.INTERNAL_ERROR);
      expect(JSON.stringify(response.body)).not.toContain("postgres://");
    });
  });

  describe("TC-DEP-STATE-HTTP-4 授权", () => {
    it("viewer 角色 → 403 / 40004，required_action 是 agent:enable", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).post(`${BASE}/enable`);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("agent:enable");
      expect(enableUseCase.calls).toHaveLength(0);

      await viewerApp.close();
    });

    it("viewer 角色调禁用 → required_action 是 agent:disable", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).post(`${BASE}/disable`);

      expect(response.status).toBe(403);
      expect(response.body.details.required_action).toBe("agent:disable");

      await viewerApp.close();
    });

    it("operator 角色 → 200（运维角色有 agent:enable / agent:disable）", async () => {
      const operatorApp = await build(["operator"]);

      const enableResponse = await request(operatorApp.getHttpServer()).post(`${BASE}/enable`);
      const disableResponse = await request(operatorApp.getHttpServer()).post(`${BASE}/disable`);

      expect(enableResponse.status).toBe(200);
      expect(disableResponse.status).toBe(200);

      await operatorApp.close();
    });
  });

  describe("TC-DEP-STATE-HTTP-5 请求体", () => {
    it("本端点不接受请求体：带 body 也不改变语义（期望态迁移没有可变参数）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/enable`)
        .send({ status: "enabled" });

      expect(response.status).toBe(200);
      expect(enableUseCase.calls).toHaveLength(1);
    });
  });
});

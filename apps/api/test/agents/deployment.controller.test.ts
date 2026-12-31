/**
 * 部署参数更新端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `updateDeployment`：请求体 `additionalProperties: false`、
 *     `minProperties: 1`、`weight` 取值范围 0 ~ 10000、
 *     `display_name_override` 长度上限 128；
 *   - CT-31：入参校验发生在 **Controller 层**（越界值 → 10001，用例**不被调用**）；
 *   - C-18：包络字段集恒定 6 项；
 *   - api-index §8：权限点 `deployment:update`（`viewer` 无此权限）。
 *
 * 用例编号：TC-DEP-HTTP-1 ~ TC-DEP-HTTP-4。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type {
  UpdateDeploymentCommand,
  UpdateDeploymentResult,
} from "../../src/application/lifecycle/update-deployment.usecase";
import { UpdateDeploymentUseCase } from "../../src/application/lifecycle/update-deployment.usecase";
import { DeploymentController } from "../../src/interface/agents/deployment.controller";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { FIXTURE, FakeAuditSink, FakeAuthorizationRepository, principal } from "../support/fakes";

const PATH = `/v1/projects/${FIXTURE.project_id}/agents/${FIXTURE.agent_id}/deployments/${FIXTURE.deployment_id}`;

/** 更新用例的假实现。 */
class StubUseCase {
  readonly calls: UpdateDeploymentCommand[] = [];
  result: UpdateDeploymentResult | Error = {
    deployment_id: FIXTURE.deployment_id,
    agent_id: FIXTURE.agent_id,
    version_id: FIXTURE.version_id,
    weight: 30,
    display_name_override: undefined,
    changed_fields: ["weight"],
  };

  async execute(command: UpdateDeploymentCommand): Promise<UpdateDeploymentResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

describe("PATCH /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}", () => {
  let app: INestApplication;
  let useCase: StubUseCase;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [DeploymentController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: UpdateDeploymentUseCase, useValue: useCase },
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
    useCase = new StubUseCase();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-DEP-HTTP-1 请求体校验（CT-31）", () => {
    it("请求体不是 JSON 对象 → 10001", async () => {
      const response = await request(app.getHttpServer()).patch(PATH).send([1, 2]);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.data).toBeNull();
      expect(response.body.details.field).toBe("body");
      expect(useCase.calls).toHaveLength(0);
    });

    it("空对象 → 10001（minProperties: 1，「什么都没改」必须报错而不是静默成功）", async () => {
      const response = await request(app.getHttpServer()).patch(PATH).send({});

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("body");
      expect(useCase.calls).toHaveLength(0);
    });

    it("含未知字段 → 10001（additionalProperties: false）", async () => {
      const response = await request(app.getHttpServer())
        .patch(PATH)
        .send({ weight: 10, status: "enabled" });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("status");
      expect(useCase.calls).toHaveLength(0);
    });

    it("weight 越界（负数 / 超过 10000 / 非整数）→ 10001", async () => {
      for (const weight of [-1, 10_001, 1.5, "50"]) {
        const response = await request(app.getHttpServer()).patch(PATH).send({ weight });
        expect(response.status).toBe(400);
        expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
        expect(response.body.details.field).toBe("weight");
      }
      expect(useCase.calls).toHaveLength(0);
    });

    it("display_name_override 超长 → 10001", async () => {
      const response = await request(app.getHttpServer())
        .patch(PATH)
        .send({ display_name_override: "x".repeat(129) });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("display_name_override");
      expect(useCase.calls).toHaveLength(0);
    });

    it("config 不是 JSON 对象 → 10001", async () => {
      const response = await request(app.getHttpServer())
        .patch(PATH)
        .send({ config: ["a"] });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("config");
      expect(useCase.calls).toHaveLength(0);
    });
  });

  describe("TC-DEP-HTTP-2 成功响应", () => {
    it("更新权重 → 200，data 带 changed_fields", async () => {
      const response = await request(app.getHttpServer()).patch(PATH).send({ weight: 30 });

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
      expect(response.body.data.weight).toBe(30);
      expect(response.body.data.changed_fields).toEqual(["weight"]);
      expect(useCase.calls[0]).toMatchObject({
        agent_id: FIXTURE.agent_id,
        deployment_id: FIXTURE.deployment_id,
        weight: 30,
      });
    });

    it("空展示名表示清除覆盖 → 透传空串给用例", async () => {
      await request(app.getHttpServer()).patch(PATH).send({ display_name_override: "" });

      expect(useCase.calls[0]?.display_name_override).toBe("");
    });

    it("未提供的字段不出现于命令里（区分「不改」与「清除」）", async () => {
      await request(app.getHttpServer()).patch(PATH).send({ weight: 30 });

      const command = useCase.calls[0];
      expect(command?.display_name_override).toBeUndefined();
      expect(command?.config).toBeUndefined();
    });
  });

  describe("TC-DEP-HTTP-3 失败映射", () => {
    it("部署不存在 → 404 + 20011 DEPLOYMENT_NOT_FOUND", async () => {
      useCase.result = new PlatformError(ERROR_CODES.DEPLOYMENT_NOT_FOUND, "部署不存在");

      const response = await request(app.getHttpServer()).patch(PATH).send({ weight: 30 });

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.DEPLOYMENT_NOT_FOUND);
      expect(response.body.data).toBeNull();
    });

    it("未知异常 → 500 + 50001，且不泄漏原始异常信息", async () => {
      useCase.result = new Error("连接串 postgres://user:pass@host/db 泄漏");

      const response = await request(app.getHttpServer()).patch(PATH).send({ weight: 30 });

      expect(response.status).toBe(500);
      expect(response.body.code).toBe(ERROR_CODES.INTERNAL_ERROR);
      expect(JSON.stringify(response.body)).not.toContain("postgres://");
    });
  });

  describe("TC-DEP-HTTP-4 授权", () => {
    it("viewer 角色 → 403 / 40004，required_action 是 deployment:update", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).patch(PATH).send({ weight: 30 });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("deployment:update");
      expect(useCase.calls).toHaveLength(0);

      await viewerApp.close();
    });

    it("operator 角色 → 200（运维角色有 deployment:update）", async () => {
      const operatorApp = await build(["operator"]);

      const response = await request(operatorApp.getHttpServer()).patch(PATH).send({ weight: 30 });

      expect(response.status).toBe(200);
      expect(useCase.calls).toHaveLength(1);

      await operatorApp.close();
    });
  });
});

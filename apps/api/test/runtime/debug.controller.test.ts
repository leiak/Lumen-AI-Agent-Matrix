/**
 * 调试端点（HTTP 表面）测试。
 *
 * ## 覆盖的契约测试编号
 *
 * | 编号                | 断言                                                                  |
 * | ------------------- | --------------------------------------------------------------------- |
 * | `TC-DEBUG-HTTP-1`  | `POST .../debug` → 200，包络 6 键，`data` 是智能体返回的业务数据      |
 * | `TC-DEBUG-HTTP-2`  | `options.async=true` → 400 + `10001`，且**不**触达用例（CT-31）      |
 * | `TC-DEBUG-HTTP-3`  | 请求体校验：缺字段 / 未知字段 / `stream=true` → 400 + `10001`         |
 * | `TC-DEBUG-HTTP-4`  | 授权：viewer → 403 / `40004`，`required_action` 是 `agent:debug`     |
 * | `TC-DEBUG-HTTP-5`  | 授权：developer → 200（调试是开发侧动作）                             |
 * | `TC-DEBUG-HTTP-6`  | 环境闸门：`40005 ENV_FORBIDDEN` 映射为 HTTP 403，附带 `environment`   |
 *
 * 规则 TS-20：用例编号与文件名一一对应，`it()` 标题必须含完整编号。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import {
  DebugAgentUseCase,
  type DebugAgentCommand,
} from "../../src/application/runtime/debug-agent.usecase";
import type { InvokeAgentResult } from "../../src/application/runtime/invoke-agent.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { DebugController } from "../../src/interface/runtime/debug.controller";
import { FIXTURE, FakeAuditSink, FakeAuthorizationRepository, principal } from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/agents/${FIXTURE.agent_id}`;

/** 调试用例的假实现。 */
class StubDebugUseCase {
  readonly calls: DebugAgentCommand[] = [];
  result: InvokeAgentResult | Error = { kind: "sync", data: { ok: true } };

  async execute(command: DebugAgentCommand): Promise<InvokeAgentResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

describe("调试端点", () => {
  let app: INestApplication;
  let debugUseCase: StubDebugUseCase;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [DebugController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: DebugAgentUseCase, useValue: debugUseCase },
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
    debugUseCase = new StubDebugUseCase();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-DEBUG-HTTP-1 调试调用", () => {
    it("POST .../debug → 200，包络 6 键，data 是智能体返回的业务数据", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/debug`)
        .send({ capability: "review", input: { contract_id: "ct_8842" } });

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
      expect(response.body.data).toEqual({ ok: true });
    });

    it("路径里的 agent_id 与请求体一起透传给用例", async () => {
      await request(app.getHttpServer())
        .post(`${BASE}/debug`)
        .send({ capability: "review", input: { contract_id: "ct_8842" } });

      expect(debugUseCase.calls).toHaveLength(1);
      expect(debugUseCase.calls[0]).toMatchObject({
        agent_id: FIXTURE.agent_id,
        capability: "review",
        input: { contract_id: "ct_8842" },
      });
    });
  });

  describe("TC-DEBUG-HTTP-2 异步不被接受", () => {
    it("options.async=true → 400 + 10001，且不触达用例（CT-31）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/debug`)
        .send({ capability: "review", input: {}, options: { async: true } });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(debugUseCase.calls).toHaveLength(0);
    });
  });

  describe("TC-DEBUG-HTTP-3 请求体校验", () => {
    it("缺少 capability → 400 + 10001，且不触达用例", async () => {
      const response = await request(app.getHttpServer()).post(`${BASE}/debug`).send({ input: {} });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(debugUseCase.calls).toHaveLength(0);
    });

    it("未知字段 → 400 + 10001（additionalProperties: false）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/debug`)
        .send({ capability: "review", input: {}, unknown: 1 });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(debugUseCase.calls).toHaveLength(0);
    });

    it("options.stream=true → 400 + 10001（流式只走 /invoke/stream，C-110）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/debug`)
        .send({ capability: "review", input: {}, options: { stream: true } });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(debugUseCase.calls).toHaveLength(0);
    });
  });

  describe("TC-DEBUG-HTTP-4 授权", () => {
    it("viewer 角色 → 403 / 40004，required_action 是 agent:debug", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer())
        .post(`${BASE}/debug`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("agent:debug");
      expect(debugUseCase.calls).toHaveLength(0);

      await viewerApp.close();
    });

    it("operator 角色 → 403 / 40004（调试是开发侧动作）", async () => {
      const operatorApp = await build(["operator"]);

      const response = await request(operatorApp.getHttpServer())
        .post(`${BASE}/debug`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);

      await operatorApp.close();
    });
  });

  describe("TC-DEBUG-HTTP-5 角色矩阵", () => {
    it("developer 角色 → 200", async () => {
      const developerApp = await build(["developer"]);

      const response = await request(developerApp.getHttpServer())
        .post(`${BASE}/debug`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(200);

      await developerApp.close();
    });
  });

  describe("TC-DEBUG-HTTP-6 环境闸门的错误映射", () => {
    it("用例抛出 40005 → HTTP 403，details 带 environment", async () => {
      debugUseCase.result = new PlatformError(ERROR_CODES.ENV_FORBIDDEN, "当前环境不允许该操作", {
        environment: "prod",
      });

      const response = await request(app.getHttpServer())
        .post(`${BASE}/debug`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ENV_FORBIDDEN);
      expect(response.body.details.environment).toBe("prod");
    });
  });
});

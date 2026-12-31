/**
 * 注册端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - api-index §8.1：`Idempotency-Key` 走**请求头**，不进请求体（C-70）；
 *   - api-index §8.2：**全部**响应都带 `X-Platform-Trace-Id` / `X-Request-Id`；
 *   - C-18：包络字段集恒定 6 项，失败时 `data` 恒为 `null`；
 *   - C-69 / TC-CRED-LEAK-1：`201` 的响应里有一次性凭证明文，
 *     `200`（幂等命中）的响应里**整个字段都不出现**；
 *   - openapi `registerAgent`：请求体 `additionalProperties: false`，
 *     未知字段必须被服务端拒绝。
 *
 * 用例编号：TC-REG-HTTP-1 ~ TC-REG-HTTP-6、TC-CRED-LEAK-2。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type {
  RegisterAgentCommand,
  RegisterAgentResult,
} from "../../src/application/registration/register-agent.usecase";
import { RegisterAgentUseCase } from "../../src/application/registration/register-agent.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { RegisterAgentController } from "../../src/interface/agents/register-agent.controller";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { FIXTURE, FakeAuditSink, FakeAuthorizationRepository, principal } from "../support/fakes";

const PROJECT_ID = FIXTURE.project_id;
const PATH = `/v1/projects/${PROJECT_ID}/agents/register`;

/** 用例的假实现：记录调用参数，按需返回预设结果。 */
class StubUseCase {
  readonly calls: { command: RegisterAgentCommand; ctx: unknown }[] = [];
  result: RegisterAgentResult | Error = {
    kind: "registered",
    agent_id: FIXTURE.agent_id,
    version_id: FIXTURE.version_id,
    deployment_id: FIXTURE.deployment_id,
    instance_id: FIXTURE.instance_id,
    environment_id: FIXTURE.environment_id,
    status: "enabled",
    credential: {
      type: "api_key",
      key: "ak_test_ab12_00112233445566778899aabbccddeeff",
      expires_at: undefined,
    },
    idempotent: false,
    http_status: 201,
  };

  async execute(command: RegisterAgentCommand, ctx: unknown): Promise<RegisterAgentResult> {
    this.calls.push({ command, ctx });
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

describe("POST /v1/projects/{project_id}/agents/register", () => {
  let app: INestApplication;
  let useCase: StubUseCase;

  beforeEach(async () => {
    useCase = new StubUseCase();
    const moduleRef = await Test.createTestingModule({
      controllers: [RegisterAgentController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository()),
        },
        { provide: RegisterAgentUseCase, useValue: useCase },
        AuthGuard,
        PermissionGuard,
        { provide: AUDIT_SINK, useValue: new FakeAuditSink() },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new PlatformExceptionFilter());
    const middleware = new RequestMetaMiddleware();
    app.use((req: Request, res: Response, next: NextFunction) => {
      middleware.use(req, res, next);
    });
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-REG-HTTP-1 请求体解析", () => {
    it("请求体不是 JSON 对象 → 10001", async () => {
      const response = await request(app.getHttpServer()).post(PATH).send([1, 2, 3]);
      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.data).toBeNull();
      expect(response.body.details.field).toBe("body");
    });

    it("请求体含未知字段 → 10001（additionalProperties: false）", async () => {
      const response = await request(app.getHttpServer())
        .post(PATH)
        .send({ manifest: {}, idempotency_key: "k-1" });
      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      // `idempotency_key` 在请求体里是**非法**的——它只走请求头（C-70）。
      expect(response.body.details.field).toBe("idempotency_key");
      expect(useCase.calls).toHaveLength(0);
    });

    it("缺少 manifest → 10001", async () => {
      const response = await request(app.getHttpServer()).post(PATH).send({ dry_run: true });
      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("manifest");
    });

    it("dry_run 不是布尔值 → 10001", async () => {
      const response = await request(app.getHttpServer())
        .post(PATH)
        .send({ manifest: {}, dry_run: "true" });
      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("dry_run");
    });

    it("Idempotency-Key 超长 → 10001（不落到用例）", async () => {
      const response = await request(app.getHttpServer())
        .post(PATH)
        .set("Idempotency-Key", "k".repeat(129))
        .send({ manifest: {} });
      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("Idempotency-Key");
      expect(useCase.calls).toHaveLength(0);
    });
  });

  describe("TC-REG-HTTP-2 状态码与包络", () => {
    it("创建成功 → 201，包络 6 字段齐备", async () => {
      const response = await request(app.getHttpServer())
        .post(PATH)
        .send({ manifest: { schema_version: "1.1" } });

      expect(response.status).toBe(201);
      expect(response.body.code).toBe(ERROR_CODES.OK);
      expect(Object.keys(response.body).sort()).toEqual([
        "code",
        "data",
        "message",
        "request_id",
        "timestamp",
        "trace_id",
      ]);
      expect(response.body.data.agent_id).toBe(FIXTURE.agent_id);
      expect(response.body.data.idempotent).toBe(false);
      expect(response.body.data.credential.type).toBe("api_key");
      expect(response.body.data.credential.key).toContain("ak_test_ab12");
    });

    it("幂等命中 → 200，且 credential 字段**整个不出现**", async () => {
      useCase.result = {
        kind: "registered",
        agent_id: FIXTURE.agent_id,
        version_id: FIXTURE.version_id,
        deployment_id: FIXTURE.deployment_id,
        instance_id: FIXTURE.instance_id,
        environment_id: FIXTURE.environment_id,
        status: "enabled",
        credential: undefined,
        idempotent: true,
        http_status: 200,
      };

      const response = await request(app.getHttpServer())
        .post(PATH)
        .send({ manifest: { schema_version: "1.1" } });

      expect(response.status).toBe(200);
      expect(response.body.data.idempotent).toBe(true);
      // 字段不存在，而不是值为 null——null 会被误读成"凭证为空"。
      expect(Object.keys(response.body.data)).not.toContain("credential");
    });

    it("dry_run → 200，data 形如 {valid, errors}", async () => {
      useCase.result = { kind: "dry_run", valid: true, errors: [] };

      const response = await request(app.getHttpServer())
        .post(PATH)
        .send({ manifest: { schema_version: "1.1" }, dry_run: true });

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({ valid: true, errors: [] });
    });

    it("dry_run 校验失败 → 200 + valid=false + errors[]", async () => {
      useCase.result = {
        kind: "dry_run",
        valid: false,
        errors: [
          {
            path: "/agent/name",
            keyword: "pattern",
            message: "不满足 Manifest Schema",
            code: ERROR_CODES.MANIFEST_INVALID,
          },
        ],
      };

      const response = await request(app.getHttpServer())
        .post(PATH)
        .send({ manifest: {}, dry_run: true });

      expect(response.status).toBe(200);
      expect(response.body.data.valid).toBe(false);
      expect(response.body.data.errors).toHaveLength(1);
      expect(response.body.data.errors[0].path).toBe("/agent/name");
    });
  });

  describe("TC-REG-HTTP-3 幂等键走请求头（C-70）", () => {
    it("请求头里的 Idempotency-Key 透传给用例", async () => {
      await request(app.getHttpServer())
        .post(PATH)
        .set("Idempotency-Key", "k-1")
        .send({ manifest: {} });

      expect(useCase.calls).toHaveLength(1);
      expect(useCase.calls[0]?.command.idempotency_key).toBe("k-1");
    });

    it("不带该头 → 传给用例的是 undefined", async () => {
      await request(app.getHttpServer()).post(PATH).send({ manifest: {} });
      expect(useCase.calls[0]?.command.idempotency_key).toBeUndefined();
    });

    it("请求体里的 idempotency_key 不被采信（已在上文按未知字段拒绝）", async () => {
      await request(app.getHttpServer()).post(PATH).send({ manifest: {}, idempotency_key: "k-1" });
      expect(useCase.calls).toHaveLength(0);
    });
  });

  describe("TC-REG-HTTP-4 失败映射", () => {
    it("用例抛 20005 → HTTP 409 + 恒定失败包络", async () => {
      useCase.result = new PlatformError(ERROR_CODES.AGENT_NAME_CONFLICT, "智能体名称冲突", {
        name: "reviewer",
        existing_agent_id: FIXTURE.agent_id,
      });

      const response = await request(app.getHttpServer()).post(PATH).send({ manifest: {} });

      expect(response.status).toBe(409);
      expect(response.body.code).toBe(ERROR_CODES.AGENT_NAME_CONFLICT);
      expect(response.body.data).toBeNull();
      expect(response.body.details.name).toBe("reviewer");
      expect(Object.keys(response.body)).toContain("timestamp");
    });

    it("用例抛 20008 → HTTP 503（依赖侧不健康，C-11）", async () => {
      useCase.result = new PlatformError(ERROR_CODES.HEALTH_CHECK_FAILED, "健康检查失败", {
        health_path: "/v1/health",
        upstream_status: 503,
        reason: "upstream_status_503",
      });

      const response = await request(app.getHttpServer()).post(PATH).send({ manifest: {} });

      expect(response.status).toBe(503);
      expect(response.body.code).toBe(ERROR_CODES.HEALTH_CHECK_FAILED);
      expect(response.body.details.health_path).toBe("/v1/health");
    });

    it("用例抛未知异常 → 50001，且响应体不含原始异常信息", async () => {
      useCase.result = new Error("数据库连接串 postgres://user:pass@host/db 泄漏");
      const response = await request(app.getHttpServer()).post(PATH).send({ manifest: {} });

      expect(response.status).toBe(500);
      expect(response.body.code).toBe(ERROR_CODES.INTERNAL_ERROR);
      expect(JSON.stringify(response.body)).not.toContain("postgres://");
    });
  });

  describe("TC-REG-HTTP-5 链路标识", () => {
    it("响应头带 X-Platform-Trace-Id 与 X-Request-Id", async () => {
      const response = await request(app.getHttpServer()).post(PATH).send({ manifest: {} });

      expect(response.headers["x-platform-trace-id"]).toMatch(/^tr_[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(response.headers["x-request-id"]).toMatch(/^req_[0-9A-HJKMNP-TV-Z]{26}$/);
    });

    it("包络里的 trace_id / request_id 与响应头一致", async () => {
      const response = await request(app.getHttpServer()).post(PATH).send({ manifest: {} });

      expect(response.body.trace_id).toBe(response.headers["x-platform-trace-id"]);
      expect(response.body.request_id).toBe(response.headers["x-request-id"]);
    });

    it("失败响应的 trace_id 同样来自中间件（不会因为抛异常而丢失）", async () => {
      useCase.result = new PlatformError(ERROR_CODES.MANIFEST_INVALID, "Manifest 校验失败");
      const response = await request(app.getHttpServer()).post(PATH).send({ manifest: {} });

      expect(response.body.trace_id).toBe(response.headers["x-platform-trace-id"]);
      expect(response.body.trace_id).not.toBe("");
    });
  });

  describe("TC-REG-HTTP-6 认证与授权", () => {
    it("凭据类型不被接受 → 401 / 40002", async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [RegisterAgentController],
        providers: [
          {
            provide: PRINCIPAL_RESOLVER,
            useValue: { resolve: async () => principal({ principal_type: "agent" }) },
          },
          {
            provide: AuthorizationService,
            useValue: new AuthorizationService(new FakeAuthorizationRepository()),
          },
          { provide: RegisterAgentUseCase, useValue: useCase },
          AuthGuard,
          PermissionGuard,
          { provide: AUDIT_SINK, useValue: new FakeAuditSink() },
        ],
      }).compile();
      const agentApp = moduleRef.createNestApplication();
      agentApp.useGlobalFilters(new PlatformExceptionFilter());
      await agentApp.init();

      const response = await request(agentApp.getHttpServer()).post(PATH).send({ manifest: {} });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
      expect(useCase.calls).toHaveLength(0);

      await agentApp.close();
    });

    it("角色没有 agent:register 权限 → 403 / 40004", async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [RegisterAgentController],
        providers: [
          { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
          {
            provide: AuthorizationService,
            useValue: new AuthorizationService(new FakeAuthorizationRepository(["viewer"])),
          },
          { provide: RegisterAgentUseCase, useValue: useCase },
          AuthGuard,
          PermissionGuard,
          { provide: AUDIT_SINK, useValue: new FakeAuditSink() },
        ],
      }).compile();
      const viewerApp = moduleRef.createNestApplication();
      viewerApp.useGlobalFilters(new PlatformExceptionFilter());
      await viewerApp.init();

      const response = await request(viewerApp.getHttpServer()).post(PATH).send({ manifest: {} });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("agent:register");
      expect(useCase.calls).toHaveLength(0);

      await viewerApp.close();
    });
  });

  describe("TC-CRED-LEAK-2 凭证明文只出现在 201 响应里", () => {
    it("201 响应带明文，且明文不出现在 trace_id / request_id 等字段里", async () => {
      const response = await request(app.getHttpServer()).post(PATH).send({ manifest: {} });

      expect(response.body.data.credential.key).toBeTruthy();
      const envelopeWithoutData = { ...response.body, data: undefined };
      expect(JSON.stringify(envelopeWithoutData)).not.toContain("ak_test_ab12");
    });
  });
});

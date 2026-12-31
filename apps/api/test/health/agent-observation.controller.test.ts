/**
 * 观测态端点（HTTP 表面）测试：心跳 / 状态上报。
 *
 * 覆盖的契约：
 *   - openapi `heartbeat` / `reportStatus`：
 *     `POST /v1/agents/{agent_id}/heartbeat`、`POST /v1/agents/{agent_id}/status`；
 *   - `docs/engineering/testing/contract-testing.md` §11.7.4（`TC-HEALTH-HTTP-*`）；
 *   - 规则 **CT-51**（无 `project_id` 的端点上 `ctx.project_id` 恒为空串 `""`）、
 *     **CT-49**（观测态只有裁决器能写：证据路径不改状态）；
 *   - AS-03（凭据不得互相降级）、AS-07（不信任路径里的 `agent_id`）；
 *   - 冲突裁决 **C-85**（无项目上下文端点）、**C-93**（归属校验统一报 `40009`）。
 *
 * 用例编号：TC-HEALTH-HTTP-1 ~ TC-HEALTH-HTTP-6。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type { AuthorizationRepository } from "../../src/application/authorization/authorization.repository";
import type {
  HeartbeatCommand,
  HeartbeatResult,
} from "../../src/application/health/heartbeat.usecase";
import { RecordHeartbeatUseCase } from "../../src/application/health/heartbeat.usecase";
import type {
  StatusReportCommand,
  StatusReportResult,
} from "../../src/application/health/status-report.usecase";
import { RecordStatusReportUseCase } from "../../src/application/health/status-report.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { AgentObservationController } from "../../src/interface/health/agent-observation.controller";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { FIXTURE, FakeAuditSink, principal } from "../support/fakes";

const BASE = `/v1/agents/${FIXTURE.agent_id}`;

/** 心跳用例的假实现。 */
class StubHeartbeat {
  readonly commands: HeartbeatCommand[] = [];
  readonly contexts: RequestContext[] = [];
  result: HeartbeatResult | Error = {
    instance_id: FIXTURE.instance_id,
    next_heartbeat_in_sec: 30,
    server_time: "2026-12-16T10:00:00.000Z",
  };

  async execute(command: HeartbeatCommand, ctx: RequestContext): Promise<HeartbeatResult> {
    this.commands.push(command);
    this.contexts.push(ctx);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 状态上报用例的假实现。 */
class StubStatusReport {
  readonly commands: StatusReportCommand[] = [];
  readonly contexts: RequestContext[] = [];
  result: StatusReportResult | Error = {
    instance_id: FIXTURE.instance_id,
    server_time: "2026-12-16T10:00:00.000Z",
  };

  async execute(command: StatusReportCommand, ctx: RequestContext): Promise<StatusReportResult> {
    this.commands.push(command);
    this.contexts.push(ctx);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/**
 * 授权仓储的假实现：**任何**项目归属查询都会被记录下来。
 *
 * 观测态端点没有 `project_id`，因此**不应该**发生项目归属查询——
 * 这条断言就是 TC-HEALTH-HTTP-6 的核心。
 */
class SpyAuthorizationRepository implements AuthorizationRepository {
  readonly projectTenantQueries: string[] = [];

  async findProjectRoles(ctx: RequestContext): Promise<never[]> {
    void ctx;
    return [];
  }

  async findTenantRoles(ctx: RequestContext, userId: string): Promise<readonly Role[]> {
    void ctx;
    void userId;
    return [];
  }

  async findProjectTenant(_ctx: RequestContext, projectId: string): Promise<string | null> {
    this.projectTenantQueries.push(projectId);
    return FIXTURE.tenant_id;
  }
}

interface Stubs {
  readonly heartbeat: StubHeartbeat;
  readonly status: StubStatusReport;
  readonly authorization: SpyAuthorizationRepository;
}

describe("观测态端点", () => {
  let app: INestApplication;
  let stubs: Stubs;

  /** 造一个会抛错的凭据解析器（模拟缺凭据 / 无效凭据）。 */
  const resolverReturning = (
    resolve: (
      headers: Record<string, string | string[] | undefined>,
    ) => Promise<ReturnType<typeof principal>>,
  ): { resolve: typeof resolve } => ({ resolve });

  const build = async (resolver: { resolve: unknown }): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AgentObservationController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: resolver },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(stubs.authorization),
        },
        { provide: RecordHeartbeatUseCase, useValue: stubs.heartbeat },
        { provide: RecordStatusReportUseCase, useValue: stubs.status },
        AuthGuard,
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

  /** 默认的凭据解析器：合法 Agent Key → agent 主体。 */
  const validAgentResolver = (): { resolve: unknown } =>
    resolverReturning(async () =>
      principal({ principal_type: "agent", subject: FIXTURE.agent_id, agent_id: FIXTURE.agent_id }),
    );

  beforeEach(async () => {
    stubs = {
      heartbeat: new StubHeartbeat(),
      status: new StubStatusReport(),
      authorization: new SpyAuthorizationRepository(),
    };
    app = await build(validAgentResolver());
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-HEALTH-HTTP-1 缺凭据", () => {
    it("无 X-Agent-Key → 401 + 40002 UNAUTHENTICATED", async () => {
      await app.close();
      app = await build(
        resolverReturning(async () => {
          throw new PlatformError(ERROR_CODES.UNAUTHENTICATED, "缺少 X-Agent-Key");
        }),
      );

      const response = await request(app.getHttpServer())
        .post(`${BASE}/heartbeat`)
        .send({ instance_id: FIXTURE.instance_id, status: "healthy" });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
      expect(stubs.heartbeat.commands).toHaveLength(0);
    });
  });

  describe("TC-HEALTH-HTTP-2 无效凭据", () => {
    it("key 不存在 → 401 + 40008 AGENT_KEY_INVALID，details.reason = not_found", async () => {
      await app.close();
      app = await build(
        resolverReturning(async () => {
          throw new PlatformError(ERROR_CODES.AGENT_KEY_INVALID, "Agent Key 不存在", {
            reason: "not_found",
          });
        }),
      );

      const response = await request(app.getHttpServer())
        .post(`${BASE}/heartbeat`)
        .send({ instance_id: FIXTURE.instance_id, status: "healthy" });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.AGENT_KEY_INVALID);
      expect(response.body.details.reason).toBe("not_found");
    });
  });

  describe("TC-HEALTH-HTTP-3 主体不一致", () => {
    it("key 反查的 agent_id 与路径不一致 → 403 + 40009 AGENT_KEY_MISMATCH", async () => {
      await app.close();
      app = await build(
        resolverReturning(async () =>
          principal({
            principal_type: "agent",
            subject: "agt_OTHEROWNER0000000000000000",
            agent_id: "agt_OTHEROWNER0000000000000000",
          }),
        ),
      );

      const response = await request(app.getHttpServer())
        .post(`${BASE}/heartbeat`)
        .send({ instance_id: FIXTURE.instance_id, status: "healthy" });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.AGENT_KEY_MISMATCH);
      expect(stubs.heartbeat.commands).toHaveLength(0);
    });
  });

  describe("TC-HEALTH-HTTP-4 心跳成功", () => {
    it("200，包络 6 键，data 含 next_heartbeat_in_sec 与 server_time", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/heartbeat`)
        .send({ instance_id: FIXTURE.instance_id, status: "healthy" });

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
        instance_id: FIXTURE.instance_id,
        next_heartbeat_in_sec: 30,
        server_time: "2026-12-16T10:00:00.000Z",
      });
    });

    it("路径不含 project_id（AS-08 / C-39）", async () => {
      await request(app.getHttpServer())
        .post(`${BASE}/heartbeat`)
        .send({ instance_id: FIXTURE.instance_id, status: "healthy" });

      expect(stubs.heartbeat.commands).toHaveLength(1);
      expect(stubs.heartbeat.commands[0]).toMatchObject({
        agent_id: FIXTURE.agent_id,
        instance_id: FIXTURE.instance_id,
        status: "healthy",
      });
    });

    it("状态取值非法 → 400 / 10001 INVALID_PARAM（不进用例）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/heartbeat`)
        .send({ instance_id: FIXTURE.instance_id, status: "unknown" });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(stubs.heartbeat.commands).toHaveLength(0);
    });

    it("请求体含未知字段 → 400 / 10001（additionalProperties: false）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/heartbeat`)
        .send({ instance_id: FIXTURE.instance_id, status: "healthy", nope: 1 });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(stubs.heartbeat.commands).toHaveLength(0);
    });

    it("缺 instance_id → 400 / 10001", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/heartbeat`)
        .send({ status: "healthy" });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
    });
  });

  describe("TC-HEALTH-HTTP-5 状态上报成功", () => {
    it("200，data 含 instance_id 与 server_time", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/status`)
        .send({ instance_id: FIXTURE.instance_id, status: "degraded" });

      expect(response.status).toBe(200);
      expect(response.body.code).toBe(ERROR_CODES.OK);
      expect(response.body.data).toMatchObject({
        instance_id: FIXTURE.instance_id,
        server_time: "2026-12-16T10:00:00.000Z",
      });
    });

    it("命令透传给用例：status / instance_id 原样", async () => {
      await request(app.getHttpServer())
        .post(`${BASE}/status`)
        .send({ instance_id: FIXTURE.instance_id, status: "unhealthy", reason: "上游超时" });

      expect(stubs.status.commands[0]).toMatchObject({
        agent_id: FIXTURE.agent_id,
        instance_id: FIXTURE.instance_id,
        status: "unhealthy",
        reason: "上游超时",
      });
    });
  });

  describe("TC-HEALTH-HTTP-6 无项目上下文", () => {
    it("ctx.project_id 恒为空串，且不发生项目归属查询（CT-51 / C-85）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/heartbeat`)
        .send({ instance_id: FIXTURE.instance_id, status: "healthy" });

      expect(response.status).toBe(200);
      expect(stubs.heartbeat.contexts[0]?.project_id).toBe("");
      expect(stubs.authorization.projectTenantQueries).toHaveLength(0);
    });

    it("状态上报端点同样没有项目上下文", async () => {
      await request(app.getHttpServer())
        .post(`${BASE}/status`)
        .send({ instance_id: FIXTURE.instance_id, status: "healthy" });

      expect(stubs.status.contexts[0]?.project_id).toBe("");
      expect(stubs.authorization.projectTenantQueries).toHaveLength(0);
    });

    it("租户上下文来自凭证反查，不来自路径", async () => {
      await request(app.getHttpServer())
        .post(`${BASE}/heartbeat`)
        .send({ instance_id: FIXTURE.instance_id, status: "healthy" });

      expect(stubs.heartbeat.contexts[0]?.tenant_id).toBe(FIXTURE.tenant_id);
      expect(stubs.heartbeat.contexts[0]?.principal_type).toBe("agent");
    });
  });
});

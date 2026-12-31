/**
 * 智能体目录端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - api-index §8（端点矩阵 15~18、20 行）：路径、认证主体、权限点；
 *   - CT-31：入参校验发生在 **Controller 层**（非法枚举值 / 越界分页 →
 *     `10001` + `details.field`，用例**不被调用**）；
 *   - C-18：包络字段集恒定 6 项；
 *   - openapi `AgentSummary` / `AgentDetail` / `AgentVersion` 的字段形状；
 *   - C-16：创建版本成功是 `201`，幂等命中是 `200`（状态码动态）。
 *
 * 用例编号：TC-AGENT-HTTP-1 ~ TC-AGENT-HTTP-12。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type {
  CreateAgentVersionCommand,
  CreateAgentVersionResult,
  DeleteAgentCommand,
  DeleteAgentResult,
  GetAgentCommand,
  ListProjectAgentsCommand,
  ListProjectAgentsResult,
  UpdateAgentCommand,
  UpdateAgentResult,
} from "../../src/application/catalog/agent-catalog.usecase";
import {
  CreateAgentVersionUseCase,
  DeleteAgentUseCase,
  GetAgentUseCase,
  ListProjectAgentsUseCase,
  UpdateAgentUseCase,
} from "../../src/application/catalog/agent-catalog.usecase";
import type { AgentDetailRecord } from "../../src/application/catalog/agent-catalog.repository";
import { AgentCatalogController } from "../../src/interface/agents/agent-catalog.controller";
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
  agentCatalogRecord,
  agentDetailRecord,
  agentListRow,
  principal,
} from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/agents`;
const ITEM = `${BASE}/${FIXTURE.agent_id}`;

/** 列表用例的假实现。 */
class StubListUseCase {
  readonly calls: ListProjectAgentsCommand[] = [];
  result: ListProjectAgentsResult | Error = {
    items: [agentListRow()],
    page: 1,
    page_size: 20,
    total: 1,
    has_next: false,
  };

  async execute(command: ListProjectAgentsCommand): Promise<ListProjectAgentsResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 详情用例的假实现。 */
class StubGetUseCase {
  readonly calls: GetAgentCommand[] = [];
  result: AgentDetailRecord | Error = agentDetailRecord();

  async execute(command: GetAgentCommand): Promise<AgentDetailRecord> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 更新用例的假实现。 */
class StubUpdateUseCase {
  readonly calls: UpdateAgentCommand[] = [];
  result: UpdateAgentResult | Error = {
    agent_id: FIXTURE.agent_id,
    changed: true,
    changed_fields: ["display_name"],
  };

  async execute(command: UpdateAgentCommand): Promise<UpdateAgentResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 删除用例的假实现。 */
class StubDeleteUseCase {
  readonly calls: DeleteAgentCommand[] = [];
  result: DeleteAgentResult | Error = {
    agent_id: FIXTURE.agent_id,
    changed: true,
    status: "deleted",
  };

  async execute(command: DeleteAgentCommand): Promise<DeleteAgentResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 创建版本用例的假实现。 */
class StubCreateVersionUseCase {
  readonly calls: CreateAgentVersionCommand[] = [];
  result: CreateAgentVersionResult | Error = {
    agent_id: FIXTURE.agent_id,
    version_id: FIXTURE.version_id,
    version: "1.1.0",
    status: "active",
    created_at: "2026-01-02T00:00:00.000Z",
    idempotent: false,
    http_status: 201,
  };

  async execute(command: CreateAgentVersionCommand): Promise<CreateAgentVersionResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

describe("智能体目录端点", () => {
  let app: INestApplication;
  let listUseCase: StubListUseCase;
  let getUseCase: StubGetUseCase;
  let updateUseCase: StubUpdateUseCase;
  let deleteUseCase: StubDeleteUseCase;
  let createVersionUseCase: StubCreateVersionUseCase;

  const build = async (
    roles: Role[] = ["project_owner"],
    principalType: "user" | "agent" = "user",
  ): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AgentCatalogController],
      providers: [
        {
          provide: PRINCIPAL_RESOLVER,
          useValue: {
            resolve: async () =>
              principal(principalType === "agent" ? { principal_type: "agent" } : {}),
          },
        },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: ListProjectAgentsUseCase, useValue: listUseCase },
        { provide: GetAgentUseCase, useValue: getUseCase },
        { provide: UpdateAgentUseCase, useValue: updateUseCase },
        { provide: DeleteAgentUseCase, useValue: deleteUseCase },
        { provide: CreateAgentVersionUseCase, useValue: createVersionUseCase },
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
    updateUseCase = new StubUpdateUseCase();
    deleteUseCase = new StubDeleteUseCase();
    createVersionUseCase = new StubCreateVersionUseCase();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-AGENT-HTTP-1 列表", () => {
    it("包络字段集恒为 6 项，data 带 items 与分页元数据", async () => {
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

    it("列表项是 AgentSummary 形状：id / name / latest_version / runtime_status", async () => {
      const response = await request(app.getHttpServer()).get(BASE);

      const item = response.body.data.items[0];
      expect(item.id).toBe(FIXTURE.agent_id);
      expect(item.name).toBe("reviewer");
      expect(item.display_name).toBe("审查助手");
      expect(item.type).toBe("api_agent");
      expect(item.status).toBe("active");
      expect(item.runtime_status).toBe("online");
      expect(item.latest_version).toBe("1.0.0");
      expect(item.deployment_id).toBe(FIXTURE.deployment_id);
      expect(item.version_id).toBe(FIXTURE.version_id);
      expect(item.environment_id).toBe(FIXTURE.environment_id);
      expect(item.weight).toBe(100);
      expect(item.tags).toEqual(["review"]);
    });

    it("未定义的字段整个不出现，而不是 null", async () => {
      listUseCase.result = {
        items: [
          agentListRow({
            vendor: undefined,
            description: undefined,
            qps: undefined,
            error_rate: undefined,
            p99_latency_ms: undefined,
            last_heartbeat_at: undefined,
          }),
        ],
        page: 1,
        page_size: 20,
        total: 1,
        has_next: false,
      };

      const response = await request(app.getHttpServer()).get(BASE);

      const item = response.body.data.items[0];
      expect(Object.keys(item)).not.toContain("vendor");
      expect(Object.keys(item)).not.toContain("description");
      expect(Object.keys(item)).not.toContain("qps");
      expect(Object.keys(item)).not.toContain("error_rate");
      expect(Object.keys(item)).not.toContain("p99_latency_ms");
      expect(Object.keys(item)).not.toContain("last_heartbeat_at");
    });
  });

  describe("TC-AGENT-HTTP-2 过滤参数校验（CT-31）", () => {
    it("非法 type → 10001 + details.field=type，用例不被调用", async () => {
      const response = await request(app.getHttpServer())
        .get(BASE)
        .query({ type: "unknown_agent" });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.data).toBeNull();
      expect(response.body.details.field).toBe("type");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("非法 runtime_status → 10001 + details.field=runtime_status", async () => {
      const response = await request(app.getHttpServer())
        .get(BASE)
        .query({ runtime_status: "healthy" });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("runtime_status");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("非法 status → 10001 + details.field=status（只接受 active / archived）", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({ status: "deleted" });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("status");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("page_size 超过上限 200 → 10001 + details.field=page_size", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({ page_size: 201 });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("page_size");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("未知过滤参数 → 10001，不静默忽略（否则调用方拿到的是未过滤的结果）", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({ q: "审查" });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("q");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("合法过滤条件原样传给用例", async () => {
      await request(app.getHttpServer()).get(BASE).query({
        environment: FIXTURE.environment_id,
        type: "api_agent",
        runtime_status: "online",
        tag: "review",
        keyword: "审查",
        status: "active",
        page: 2,
        page_size: 50,
      });

      expect(listUseCase.calls[0]).toEqual({
        filters: {
          environment: FIXTURE.environment_id,
          type: "api_agent",
          runtime_status: "online",
          tag: "review",
          keyword: "审查",
          status: "active",
        },
        page: 2,
        page_size: 50,
      });
    });

    it("不传过滤条件 → 空对象，不带 undefined 键", async () => {
      await request(app.getHttpServer()).get(BASE);

      expect(listUseCase.calls[0]?.filters).toEqual({});
    });
  });

  describe("TC-AGENT-HTTP-3 详情", () => {
    it("返回 AgentDetail：能力 / 版本 / 端点 / 凭证概览 / 依赖", async () => {
      const response = await request(app.getHttpServer()).get(ITEM);

      expect(response.status).toBe(200);
      expect(response.body.data.id).toBe(FIXTURE.agent_id);
      expect(response.body.data.name).toBe("reviewer");
      expect(response.body.data.capabilities).toEqual([]);
      expect(response.body.data.versions).toEqual([]);
      expect(response.body.data.endpoints.base_url).toBe("http://agent.internal.example.com");
      expect(response.body.data.credential_status).toEqual({
        inbound_count: 1,
        outbound_count: 0,
      });
      expect(response.body.data.dependencies).toEqual([]);
      expect(getUseCase.calls[0]).toEqual({ agent_id: FIXTURE.agent_id });
    });

    it("智能体不存在 → 404 + 20013 AGENT_NOT_FOUND", async () => {
      getUseCase.result = new PlatformError(ERROR_CODES.AGENT_NOT_FOUND, "智能体不存在");

      const response = await request(app.getHttpServer()).get(ITEM);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.AGENT_NOT_FOUND);
      expect(response.body.data).toBeNull();
    });
  });

  describe("TC-AGENT-HTTP-4 更新", () => {
    it("成功 → 200，data 带 changed 与 changed_fields", async () => {
      const response = await request(app.getHttpServer())
        .patch(ITEM)
        .send({ display_name: "新的名字" });

      expect(response.status).toBe(200);
      expect(response.body.data.agent_id).toBe(FIXTURE.agent_id);
      expect(response.body.data.changed).toBe(true);
      expect(response.body.data.changed_fields).toEqual(["display_name"]);
      expect(updateUseCase.calls[0]).toEqual({
        agent_id: FIXTURE.agent_id,
        body: { display_name: "新的名字" },
      });
    });

    it("请求体含未知字段 → 10001 + details.field，用例不被调用", async () => {
      const response = await request(app.getHttpServer()).patch(ITEM).send({ nickname: "别名" });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("nickname");
      expect(updateUseCase.calls).toHaveLength(0);
    });

    it("请求体不是 JSON 对象 → 10001 + details.field=body", async () => {
      const response = await request(app.getHttpServer())
        .patch(ITEM)
        .set("content-type", "application/json")
        .send(JSON.stringify(["display_name"]));

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("body");
      expect(updateUseCase.calls).toHaveLength(0);
    });
  });

  describe("TC-AGENT-HTTP-5 删除", () => {
    it("成功 → 200，data 带 changed 与 status", async () => {
      const response = await request(app.getHttpServer()).delete(ITEM);

      expect(response.status).toBe(200);
      expect(response.body.data.agent_id).toBe(FIXTURE.agent_id);
      expect(response.body.data.changed).toBe(true);
      expect(response.body.data.status).toBe("deleted");
      expect(deleteUseCase.calls[0]).toEqual({ agent_id: FIXTURE.agent_id });
    });

    it("幂等命中 → 200 且 changed = false", async () => {
      deleteUseCase.result = {
        agent_id: FIXTURE.agent_id,
        changed: false,
        status: "deleted",
      };

      const response = await request(app.getHttpServer()).delete(ITEM);

      expect(response.status).toBe(200);
      expect(response.body.data.changed).toBe(false);
    });
  });

  describe("TC-AGENT-HTTP-6 创建版本", () => {
    it("创建成功 → 201，data 是 AgentVersion", async () => {
      const response = await request(app.getHttpServer())
        .post(`${ITEM}/versions`)
        .send({ manifest: { agent: { name: "reviewer", version: "1.1.0" } } });

      expect(response.status).toBe(201);
      expect(response.body.code).toBe(ERROR_CODES.OK);
      expect(response.body.data.id).toBe(FIXTURE.version_id);
      expect(response.body.data.agent_id).toBe(FIXTURE.agent_id);
      expect(response.body.data.version).toBe("1.1.0");
      expect(response.body.data.status).toBe("active");
      expect(createVersionUseCase.calls[0]?.agent_id).toBe(FIXTURE.agent_id);
    });

    it("幂等命中 → 200（状态码动态，不是永远 201）", async () => {
      createVersionUseCase.result = {
        agent_id: FIXTURE.agent_id,
        version_id: FIXTURE.version_id,
        version: "1.1.0",
        status: "active",
        created_at: "2026-01-02T00:00:00.000Z",
        idempotent: true,
        http_status: 200,
      };

      const response = await request(app.getHttpServer())
        .post(`${ITEM}/versions`)
        .send({ manifest: { agent: { name: "reviewer", version: "1.1.0" } } });

      expect(response.status).toBe(200);
      expect(response.body.code).toBe(ERROR_CODES.OK);
    });

    it("缺少 manifest → 10001 + details.field=manifest", async () => {
      const response = await request(app.getHttpServer()).post(`${ITEM}/versions`).send({});

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("manifest");
      expect(createVersionUseCase.calls).toHaveLength(0);
    });

    it("请求体含未知字段 → 10001 + details.field，不静默忽略", async () => {
      const response = await request(app.getHttpServer())
        .post(`${ITEM}/versions`)
        .send({ manifest: { agent: { name: "reviewer", version: "1.1.0" } }, dry_run: true });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("dry_run");
      expect(createVersionUseCase.calls).toHaveLength(0);
    });

    it("allow_breaking 缺省 → false", async () => {
      await request(app.getHttpServer())
        .post(`${ITEM}/versions`)
        .send({ manifest: { agent: { name: "reviewer", version: "1.1.0" } } });

      expect(createVersionUseCase.calls[0]?.allow_breaking).toBe(false);
    });

    it("allow_breaking=true → 透传给用例", async () => {
      await request(app.getHttpServer())
        .post(`${ITEM}/versions`)
        .query({ allow_breaking: "true" })
        .send({ manifest: { agent: { name: "reviewer", version: "1.1.0" } } });

      expect(createVersionUseCase.calls[0]?.allow_breaking).toBe(true);
    });

    it("allow_breaking 取值非法 → 10001 + details.field=allow_breaking", async () => {
      const response = await request(app.getHttpServer())
        .post(`${ITEM}/versions`)
        .query({ allow_breaking: "yes" })
        .send({ manifest: { agent: { name: "reviewer", version: "1.1.0" } } });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("allow_breaking");
      expect(createVersionUseCase.calls).toHaveLength(0);
    });
  });

  describe("TC-AGENT-HTTP-7 认证与授权", () => {
    it("agent 主体 → 401（端点只接受 user）", async () => {
      const agentApp = await build(["project_owner"], "agent");

      const response = await request(agentApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
      expect(listUseCase.calls).toHaveLength(0);

      await agentApp.close();
    });

    it("viewer 角色读列表 → 200", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);

      await viewerApp.close();
    });

    it("viewer 角色改智能体 → 403，required_action=agent:update", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer())
        .patch(ITEM)
        .send({ display_name: "新的名字" });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("agent:update");
      expect(updateUseCase.calls).toHaveLength(0);

      await viewerApp.close();
    });

    it("viewer 角色删智能体 → 403，required_action=agent:delete", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).delete(ITEM);

      expect(response.status).toBe(403);
      expect(response.body.details.required_action).toBe("agent:delete");
      expect(deleteUseCase.calls).toHaveLength(0);

      await viewerApp.close();
    });

    it("viewer 角色创建版本 → 403，required_action=agent:version_create", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer())
        .post(`${ITEM}/versions`)
        .send({ manifest: { agent: { name: "reviewer", version: "1.1.0" } } });

      expect(response.status).toBe(403);
      expect(response.body.details.required_action).toBe("agent:version_create");
      expect(createVersionUseCase.calls).toHaveLength(0);

      await viewerApp.close();
    });
  });

  describe("TC-AGENT-HTTP-8 路径参数", () => {
    it("详情与更新的 agent_id 取自路径，不来自请求体", async () => {
      await request(app.getHttpServer()).get(ITEM);
      await request(app.getHttpServer()).patch(ITEM).send({ owner_team: "平台组" });

      expect(getUseCase.calls[0]?.agent_id).toBe(FIXTURE.agent_id);
      expect(updateUseCase.calls[0]?.agent_id).toBe(FIXTURE.agent_id);
    });
  });

  describe("TC-AGENT-HTTP-9 详情的完整字段装配", () => {
    it("能力 / 版本 / 依赖 / 端点 / 凭证到期时刻逐字段映射", async () => {
      getUseCase.result = agentDetailRecord({
        capabilities: [
          {
            capability_id: "cap_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
            name: "review",
            description: "审查文本。",
            input_schema: { type: "object" },
            output_schema: { type: "object" },
            supports_stream: true,
            supports_async: false,
            dangerous: false,
            tags: ["review"],
          },
        ],
        versions: [
          {
            version_id: FIXTURE.version_id,
            agent_id: FIXTURE.agent_id,
            version: "1.0.0",
            status: "active",
            manifest_hash: "a".repeat(64),
            changelog: "初版",
            deprecate_after: "2026-06-01",
            retire_after: "2026-09-01",
            created_at: "2026-01-01T00:00:00.000Z",
          },
        ],
        dependencies: [
          {
            source_agent_id: FIXTURE.agent_id,
            source_capability: "review",
            target_agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
            target_capability: "review",
            kind: "business_dep",
            source: "manifest",
          },
        ],
        endpoints: {
          base_url: "http://agent.internal.example.com",
          invoke_path: "/v1/invoke",
          health_path: "/v1/health",
          contract_mode: "adapted",
          adapter: "legacy-http",
        },
        credential_status: {
          inbound_count: 2,
          outbound_count: 1,
          expiring_at: "2026-06-01T00:00:00.000Z",
        },
      });

      const response = await request(app.getHttpServer()).get(ITEM);

      expect(response.status).toBe(200);
      const data = response.body.data;
      expect(data.capabilities[0].capability_id ?? data.capabilities[0].id).toBe(
        "cap_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      );
      expect(data.capabilities[0].supports_stream).toBe(true);
      expect(data.capabilities[0].tags).toEqual(["review"]);
      expect(data.versions[0].version).toBe("1.0.0");
      expect(data.versions[0].manifest_hash).toBe("a".repeat(64));
      expect(data.versions[0].deprecate_after).toBe("2026-06-01");
      expect(data.versions[0].retire_after).toBe("2026-09-01");
      expect(data.versions[0].changelog).toBe("初版");
      expect(data.dependencies[0].kind).toBe("business_dep");
      expect(data.dependencies[0].target_capability).toBe("review");
      expect(data.endpoints.adapter).toBe("legacy-http");
      expect(data.endpoints.contract_mode).toBe("adapted");
      expect(data.credential_status).toEqual({
        inbound_count: 2,
        outbound_count: 1,
        expiring_at: "2026-06-01T00:00:00.000Z",
      });
    });

    it("没有部署绑定与接入端点 → 这些字段整个不出现（不是 null）", async () => {
      getUseCase.result = agentDetailRecord({
        deployment: undefined,
        endpoints: undefined,
        credential_status: { inbound_count: 0, outbound_count: 0, expiring_at: undefined },
      });

      const response = await request(app.getHttpServer()).get(ITEM);

      expect(response.status).toBe(200);
      expect(response.body.data).not.toHaveProperty("endpoints");
      expect(response.body.data).not.toHaveProperty("deployment_id");
      expect(response.body.data).not.toHaveProperty("latest_version");
      expect(response.body.data.credential_status).toEqual({ inbound_count: 0, outbound_count: 0 });
    });

    it("目录对象上未定义的字段整个不出现（不是 null）", async () => {
      getUseCase.result = agentDetailRecord({
        agent: agentCatalogRecord({
          display_name: undefined,
          vendor: undefined,
          description: undefined,
          owner_team: undefined,
        }),
      });

      const response = await request(app.getHttpServer()).get(ITEM);

      expect(response.status).toBe(200);
      expect(response.body.data).not.toHaveProperty("display_name");
      expect(response.body.data).not.toHaveProperty("vendor");
      expect(response.body.data).not.toHaveProperty("description");
      expect(response.body.data).not.toHaveProperty("owner_team");
    });
  });

  describe("TC-AGENT-HTTP-10 列表行的完整字段装配", () => {
    it("指标齐备的行 → 四个指标字段都在", async () => {
      listUseCase.result = {
        items: [agentListRow()],
        page: 1,
        page_size: 20,
        total: 1,
        has_next: false,
      };

      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);
      expect(response.body.data.items[0].qps).toBe(12.5);
      expect(response.body.data.items[0].error_rate).toBe(0.01);
      expect(response.body.data.items[0].p99_latency_ms).toBe(180);
      expect(response.body.data.items[0].last_heartbeat_at).toBe("2026-01-01T00:00:00.000Z");
      expect(response.body.data.items[0].deployment_id).toBe(FIXTURE.deployment_id);
      expect(response.body.data.items[0].environment_id).toBe(FIXTURE.environment_id);
      expect(response.body.data.items[0].weight).toBe(100);
    });

    it("指标缺备的行 → 四个指标字段都不出现", async () => {
      listUseCase.result = {
        items: [
          agentListRow({
            qps: undefined,
            error_rate: undefined,
            p99_latency_ms: undefined,
            last_heartbeat_at: undefined,
          }),
        ],
        page: 1,
        page_size: 20,
        total: 1,
        has_next: false,
      };

      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);
      const item = response.body.data.items[0];
      expect(item).not.toHaveProperty("qps");
      expect(item).not.toHaveProperty("error_rate");
      expect(item).not.toHaveProperty("p99_latency_ms");
      expect(item).not.toHaveProperty("last_heartbeat_at");
    });
  });

  describe("TC-AGENT-HTTP-11 删除的幂等返回", () => {
    it("重复删除 → 200 且 changed=false", async () => {
      deleteUseCase.result = {
        agent_id: FIXTURE.agent_id,
        changed: false,
        status: "deleted",
      };

      const response = await request(app.getHttpServer()).delete(ITEM);

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({
        agent_id: FIXTURE.agent_id,
        changed: false,
        status: "deleted",
      });
    });
  });

  describe("TC-AGENT-HTTP-12 入参解析的边界", () => {
    it("同一参数传了两次 → 10001 + details.field（过滤条件只接受单值）", async () => {
      const response = await request(app.getHttpServer()).get(
        `${BASE}?type=api_agent&type=llm_agent`,
      );

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("type");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("page 不是整数 → 10001 + details.field=page（不静默纠正成 1）", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?page=abc`);

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("page");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("page 小于 1 → 10001 + details.field=page", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?page=0`);

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("page");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("page 传了两次 → 10001 + details.field=page", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?page=1&page=2`);

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("page");
      expect(listUseCase.calls).toHaveLength(0);
    });

    it("allow_breaking=false → 透传 false（不是「没传」）", async () => {
      await request(app.getHttpServer())
        .post(`${ITEM}/versions`)
        .query({ allow_breaking: "false" })
        .send({ manifest: { agent: { name: "reviewer", version: "1.1.0" } } });

      expect(createVersionUseCase.calls[0]?.allow_breaking).toBe(false);
    });

    it("创建版本的请求体不是 JSON 对象 → 10001 + details.field=body", async () => {
      const response = await request(app.getHttpServer())
        .post(`${ITEM}/versions`)
        .set("content-type", "application/json")
        .send(JSON.stringify(["manifest"]));

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("body");
      expect(createVersionUseCase.calls).toHaveLength(0);
    });
  });
});

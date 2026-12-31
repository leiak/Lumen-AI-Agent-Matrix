/**
 * 编排端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `listOrchestrations` / `createOrchestration` / `getOrchestration` /
 *     `updateOrchestration` / `validateOrchestration` / `runOrchestration` /
 *     `listOrchestrationExecutions`；
 *   - CT-31：入参校验发生在 **Controller 层**（形状非法 / 未知字段 → `10001`），
 *     且**用例不被调用**；
 *   - C-123：`OrchestrationUpsert` **没有** `description`——写进去即拒
 *     （说明文字写在 **DSL 自己的** `description` 里，顶层没有落点）；
 *   - C-122：`create` / `update` / `run` 的 `409`（`10005 CONFLICT`）在契约里
 *     **必须声明**，而编排侧**不出现** `410`（`410` 只归 `20004 CREDENTIAL_EXPIRED`）；
 *   - TC-ORC-RUN-1：`run` 返回 **202**，`data` **恰好**是三个字段；
 *   - C-18：包络字段集恒定 6 项。
 *
 * 用例编号：TC-ORC-HTTP-1 ~ TC-ORC-HTTP-7。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type {
  ListOrchestrationsResult,
  OrchestrationView,
} from "../../src/application/orchestration/orchestration.usecase";
import {
  CreateOrchestrationUseCase,
  GetOrchestrationUseCase,
  ListOrchestrationsUseCase,
  UpdateOrchestrationUseCase,
} from "../../src/application/orchestration/orchestration.usecase";
import type {
  ListOrchestrationExecutionsResult,
  OrchestrationRunView,
  OrchestrationValidationView,
} from "../../src/application/orchestration/orchestration-run.usecase";
import {
  ListOrchestrationExecutionsUseCase,
  RunOrchestrationUseCase,
  ValidateOrchestrationUseCase,
} from "../../src/application/orchestration/orchestration-run.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { OrchestrationController } from "../../src/interface/orchestration/orchestration.controller";
import { FIXTURE, FakeAuditSink, FakeAuthorizationRepository, principal } from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/orchestrations`;
const ORC_ID = "orc_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 一份最小的 DSL（接口层只看它是不是 JSON 对象，语义由领域层判）。 */
const DSL = {
  schema_version: "1.0",
  name: "demo",
  nodes: [{ id: "start", type: "agent", agent: { agent_name: "demo", capability: "run" } }],
  edges: [],
};

/** 一条编排视图。 */
function orchestrationView(overrides: Partial<OrchestrationView> = {}): OrchestrationView {
  return {
    id: ORC_ID,
    project_id: FIXTURE.project_id,
    environment_id: FIXTURE.environment_id,
    name: "demo",
    version: "1.0.0",
    dsl: DSL as unknown as OrchestrationView["dsl"],
    status: "active",
    created_at: "2026-12-24T08:00:00.000Z",
    updated_at: "2026-12-24T08:00:00.000Z",
    ...overrides,
  };
}

/** 列表用例的假实现。 */
class StubListUseCase {
  readonly calls: { page: number; page_size: number }[] = [];
  result: ListOrchestrationsResult | Error = {
    items: [orchestrationView()],
    page: 1,
    page_size: 20,
    total: 1,
    has_next: false,
  };

  async execute(command: { page: number; page_size: number }): Promise<ListOrchestrationsResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 详情用例的假实现。 */
class StubGetUseCase {
  readonly calls: { orchestration_id: string }[] = [];
  result: OrchestrationView | Error = orchestrationView();

  async execute(command: { orchestration_id: string }): Promise<OrchestrationView> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 创建 / 更新用例的假实现。 */
class StubWriteUseCase {
  readonly calls: Record<string, unknown>[] = [];
  result: OrchestrationView | Error = orchestrationView();

  async execute(command: Record<string, unknown>): Promise<OrchestrationView> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 校验用例的假实现。 */
class StubValidateUseCase {
  readonly calls: { orchestration_id: string; draft?: unknown }[] = [];
  result: OrchestrationValidationView | Error = { valid: true, errors: [] };

  async execute(command: {
    orchestration_id: string;
    draft?: unknown;
  }): Promise<OrchestrationValidationView> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 提交执行用例的假实现。 */
class StubRunUseCase {
  readonly calls: Record<string, unknown>[] = [];
  result: OrchestrationRunView | Error = {
    workflow_id: "agentvisor_orchestration__v1_0",
    run_id: "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    execution_id: "exec_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  };

  async execute(command: Record<string, unknown>): Promise<OrchestrationRunView> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 执行记录列表用例的假实现。 */
class StubListExecutionsUseCase {
  readonly calls: { orchestration_id: string; page: number; page_size: number }[] = [];
  result: ListOrchestrationExecutionsResult | Error = {
    items: [],
    page: 1,
    page_size: 20,
    total: 0,
    has_next: false,
  };

  async execute(command: {
    orchestration_id: string;
    page: number;
    page_size: number;
  }): Promise<ListOrchestrationExecutionsResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

describe("编排端点", () => {
  let app: INestApplication;
  let listUseCase: StubListUseCase;
  let getUseCase: StubGetUseCase;
  let writeUseCase: StubWriteUseCase;
  let validateUseCase: StubValidateUseCase;
  let runUseCase: StubRunUseCase;
  let listExecutionsUseCase: StubListExecutionsUseCase;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [OrchestrationController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: ListOrchestrationsUseCase, useValue: listUseCase },
        { provide: GetOrchestrationUseCase, useValue: getUseCase },
        { provide: CreateOrchestrationUseCase, useValue: writeUseCase },
        { provide: UpdateOrchestrationUseCase, useValue: writeUseCase },
        { provide: ValidateOrchestrationUseCase, useValue: validateUseCase },
        { provide: RunOrchestrationUseCase, useValue: runUseCase },
        { provide: ListOrchestrationExecutionsUseCase, useValue: listExecutionsUseCase },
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
    writeUseCase = new StubWriteUseCase();
    validateUseCase = new StubValidateUseCase();
    runUseCase = new StubRunUseCase();
    listExecutionsUseCase = new StubListExecutionsUseCase();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-ORC-HTTP-1 编排列表", () => {
    it("GET .../orchestrations → 200，包络 6 键", async () => {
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
    });

    it("分页默认值是 page=1 / page_size=20（C-17）", async () => {
      await request(app.getHttpServer()).get(BASE);

      expect(listUseCase.calls[0]).toEqual({ page: 1, page_size: 20 });
    });

    it("未知查询参数 → 400 + 10001，且用例不被调用", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?unknown=1`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("unknown");
      expect(listUseCase.calls).toHaveLength(0);
    });
  });

  describe("TC-ORC-HTTP-2 创建编排", () => {
    const validBody = {
      name: "demo",
      environment_id: FIXTURE.environment_id,
      version: "1.0.0",
      dsl: DSL,
    };

    it("POST .../orchestrations → 201，用例收到四个字段", async () => {
      const response = await request(app.getHttpServer()).post(BASE).send(validBody);

      expect(response.status).toBe(201);
      expect(response.body.data.id).toBe(ORC_ID);
      expect(writeUseCase.calls[0]).toMatchObject({
        name: "demo",
        environment_id: FIXTURE.environment_id,
        version: "1.0.0",
      });
    });

    it("顶层 `description` 被拒（C-123：说明文字写在 DSL 自己的 `description` 里）", async () => {
      const response = await request(app.getHttpServer())
        .post(BASE)
        .send({ ...validBody, description: "一段说明" });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("description");
      expect(writeUseCase.calls).toHaveLength(0);
    });

    it("未知请求体字段 → 400 + 10001，且用例不被调用", async () => {
      const response = await request(app.getHttpServer())
        .post(BASE)
        .send({ ...validBody, foo: "bar" });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("foo");
      expect(writeUseCase.calls).toHaveLength(0);
    });

    it("缺必填字段 → 400 + 10001 + details.field", async () => {
      const { environment_id: _environmentId, ...withoutEnvironment } = validBody;
      const response = await request(app.getHttpServer()).post(BASE).send(withoutEnvironment);

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("environment_id");
      expect(writeUseCase.calls).toHaveLength(0);
    });

    it("同名同版本已存在 → 409 + 10005 CONFLICT（C-122）", async () => {
      writeUseCase.result = new PlatformError(
        ERROR_CODES.CONFLICT,
        "同名同版本的编排已存在（环境相同）",
      );

      const response = await request(app.getHttpServer()).post(BASE).send(validBody);

      expect(response.status).toBe(409);
      expect(response.body.code).toBe(ERROR_CODES.CONFLICT);
    });
  });

  describe("TC-ORC-HTTP-3 更新编排", () => {
    it("PATCH .../orchestrations/{orc_id} → 200，orc_id 透传给用例", async () => {
      const response = await request(app.getHttpServer()).patch(`${BASE}/${ORC_ID}`).send({
        name: "demo",
        environment_id: FIXTURE.environment_id,
        version: "1.0.1",
        dsl: DSL,
      });

      expect(response.status).toBe(200);
      expect(writeUseCase.calls[0]?.["orchestration_id"]).toBe(ORC_ID);
    });

    it("orc_id 格式非法 → 400 + 10001，且用例不被调用", async () => {
      const response = await request(app.getHttpServer()).patch(`${BASE}/not-an-orc-id`).send({
        name: "demo",
        environment_id: FIXTURE.environment_id,
        version: "1.0.1",
        dsl: DSL,
      });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("orc_id");
      expect(writeUseCase.calls).toHaveLength(0);
    });
  });

  describe("TC-ORC-HTTP-4 校验编排", () => {
    it("POST .../validate → 200，缺省请求体时校验已保存的编排", async () => {
      const response = await request(app.getHttpServer()).post(`${BASE}/${ORC_ID}/validate`);

      expect(response.status).toBe(200);
      expect(response.body.data.valid).toBe(true);
      expect(validateUseCase.calls[0]).toEqual({ orchestration_id: ORC_ID });
    });

    it("带 `dsl` 草稿时按草稿校验（C-120）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/${ORC_ID}/validate`)
        .send({ dsl: DSL });

      expect(response.status).toBe(200);
      expect(validateUseCase.calls[0]).toMatchObject({ orchestration_id: ORC_ID, draft: DSL });
    });

    it("请求体含 `dsl` 以外的键 → 400 + 10001 + details.field='body'（不是指向那个未知键）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/${ORC_ID}/validate`)
        .send({ dsl: DSL, foo: "bar" });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("body");
      expect(validateUseCase.calls).toHaveLength(0);
    });

    it("校验失败也是 200 + `valid=false`（校验端点是纯只读，不改状态）", async () => {
      validateUseCase.result = {
        valid: false,
        errors: [{ rule_id: "O-03", node_id: "", message: "缺少 end 节点" }],
      };

      const response = await request(app.getHttpServer()).post(`${BASE}/${ORC_ID}/validate`);

      expect(response.status).toBe(200);
      expect(response.body.data.valid).toBe(false);
      expect(response.body.data.errors[0].rule_id).toBe("O-03");
    });
  });

  describe("TC-ORC-HTTP-5 提交执行", () => {
    it("POST .../run → 202，`data` 恰好是 {workflow_id, run_id, execution_id}（TC-ORC-RUN-1）", async () => {
      const response = await request(app.getHttpServer()).post(`${BASE}/${ORC_ID}/run`);

      expect(response.status).toBe(202);
      expect(Object.keys(response.body.data).sort()).toEqual([
        "execution_id",
        "run_id",
        "workflow_id",
      ]);
    });

    it("编排已停用或已归档 → 409 + 10005 CONFLICT（C-122）", async () => {
      runUseCase.result = new PlatformError(
        ERROR_CODES.CONFLICT,
        "编排已停用或已归档，不能提交执行",
      );

      const response = await request(app.getHttpServer()).post(`${BASE}/${ORC_ID}/run`);

      expect(response.status).toBe(409);
      expect(response.body.code).toBe(ERROR_CODES.CONFLICT);
    });

    it("引擎不可用 → 503 + 50008 TEMPORAL_UNAVAILABLE（编排契约 §8.3）", async () => {
      runUseCase.result = new PlatformError(ERROR_CODES.TEMPORAL_UNAVAILABLE, "编排引擎不可用", {
        operation: "start_workflow",
      });

      const response = await request(app.getHttpServer()).post(`${BASE}/${ORC_ID}/run`);

      expect(response.status).toBe(503);
      expect(response.body.code).toBe(ERROR_CODES.TEMPORAL_UNAVAILABLE);
      expect(response.body.details.operation).toBe("start_workflow");
    });

    it("未知请求体字段 → 400 + 10001，且用例不被调用", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/${ORC_ID}/run`)
        .send({ inputs: { a: 1 }, foo: "bar" });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("foo");
      expect(runUseCase.calls).toHaveLength(0);
    });
  });

  describe("TC-ORC-HTTP-6 执行记录列表", () => {
    it("GET .../executions → 200", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}/${ORC_ID}/executions`);

      expect(response.status).toBe(200);
      expect(response.body.data.items).toEqual([]);
      expect(listExecutionsUseCase.calls[0]).toMatchObject({
        orchestration_id: ORC_ID,
        page: 1,
        page_size: 20,
      });
    });
  });

  describe("TC-ORC-HTTP-7 授权", () => {
    it("viewer 角色 → 创建编排 403（`orchestration:write`）", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).post(BASE).send({
        name: "demo",
        environment_id: FIXTURE.environment_id,
        version: "1.0.0",
        dsl: DSL,
      });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("orchestration:write");
      expect(writeUseCase.calls).toHaveLength(0);

      await viewerApp.close();
    });

    it("viewer 角色 → 列表放行（`orchestration:read` 是全部 6 个角色都有）", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);

      await viewerApp.close();
    });
  });
});

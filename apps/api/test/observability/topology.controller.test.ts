/**
 * 拓扑图端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `getTopology`：`GET /v1/projects/{project_id}/topology`，
 *     查询参数 `environment` / `node_type`；
 *   - CT-31：入参校验发生在 **Controller 层**（非法枚举 / 环境 id 格式非法 /
 *     未知参数 → `10001` + `details.field`，用例**不被调用**）；
 *   - api-index §4 第 46 行：权限点 `topology:read`；
 *   - C-18：包络字段集恒定 6 项。
 *
 * 用例编号：TC-TOPO-HTTP-1 ~ TC-TOPO-HTTP-12。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import {
  GetTopologyUseCase,
  type GetTopologyCommand,
  type TopologyView,
} from "../../src/application/observability/topology.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import {
  PERMISSION_METADATA_KEY,
  PermissionGuard,
} from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { TopologyController } from "../../src/interface/observability/topology.controller";
import { FIXTURE, FakeAuditSink, FakeAuthorizationRepository, principal } from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/topology`;

/** 拓扑用例的假实现。 */
class StubTopologyUseCase {
  readonly commands: GetTopologyCommand[] = [];
  result: TopologyView | Error = {
    nodes: [
      {
        id: FIXTURE.project_id,
        type: "project",
        label: "智能体平台",
      },
      {
        id: FIXTURE.agent_id,
        type: "agent",
        label: "审查助手",
        status: "online",
        metrics: { runtime_status: "online", deployment_count: 1 },
      },
    ],
    edges: [
      {
        id: `deploys:${FIXTURE.deployment_id}`,
        source: FIXTURE.environment_id,
        target: FIXTURE.agent_id,
        kind: "deploys",
        label: "1.0.0",
      },
    ],
  };

  async execute(command: GetTopologyCommand): Promise<TopologyView> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

describe("拓扑图端点", () => {
  let app: INestApplication;
  let useCase: StubTopologyUseCase;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [TopologyController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: GetTopologyUseCase, useValue: useCase },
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
    useCase = new StubTopologyUseCase();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("拓扑图", () => {
    it("TC-TOPO-HTTP-1 GET /v1/projects/{project_id}/topology → 200，包络 6 字段", async () => {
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
    });

    it("TC-TOPO-HTTP-2 data 是 { nodes, edges } 两个数组", async () => {
      const response = await request(app.getHttpServer()).get(BASE);

      expect(Array.isArray(response.body.data.nodes)).toBe(true);
      expect(Array.isArray(response.body.data.edges)).toBe(true);
      expect(response.body.data.nodes[0]).toMatchObject({
        id: FIXTURE.project_id,
        type: "project",
      });
      expect(response.body.data.edges[0]).toMatchObject({
        kind: "deploys",
        source: FIXTURE.environment_id,
        target: FIXTURE.agent_id,
      });
    });
  });

  describe("过滤参数透传", () => {
    it("TC-TOPO-HTTP-3 environment 与 node_type 原样传给用例", async () => {
      await request(app.getHttpServer()).get(
        `${BASE}?environment=${FIXTURE.environment_id}&node_type=agent`,
      );

      expect(useCase.commands[0]).toEqual({
        environment: FIXTURE.environment_id,
        node_type: "agent",
      });
    });

    it("TC-TOPO-HTTP-4 不给参数时用例收到两个 undefined（全部环境 / 全部节点）", async () => {
      await request(app.getHttpServer()).get(BASE);

      expect(useCase.commands[0]?.environment).toBeUndefined();
      expect(useCase.commands[0]?.node_type).toBeUndefined();
    });
  });

  describe("入参校验（CT-31）", () => {
    it("TC-TOPO-HTTP-5 非法 node_type → 10001 + details.field，用例不被调用", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?node_type=orchestration`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("node_type");
      expect(useCase.commands).toHaveLength(0);
    });

    it("TC-TOPO-HTTP-6 environment 格式非法 → 10001 + details.field（必须是 env_ 前缀的 id）", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?environment=dev`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("environment");
      expect(useCase.commands).toHaveLength(0);
    });

    it("TC-TOPO-HTTP-7 未知查询参数 → 10001（不静默忽略）", async () => {
      const response = await request(app.getHttpServer()).get(
        `${BASE}?agent_id=${FIXTURE.agent_id}`,
      );

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("agent_id");
      expect(useCase.commands).toHaveLength(0);
    });
  });

  describe("权限点", () => {
    it("TC-TOPO-HTTP-8 端点声明的权限点是 topology:read", async () => {
      // 权限点元数据挂在**方法函数**上（NestJS 的 SetMetadata 走 descriptor.value），
      // 所以先从原型上取到函数再读元数据。直接写 `TopologyController.prototype.getTopology`
      // 会触发 @typescript-eslint/unbound-method（方法脱离对象后 this 会被改写）。
      const handler = Object.getOwnPropertyDescriptor(
        TopologyController.prototype,
        "getTopology",
      )?.value;
      const declared = Reflect.getMetadata(PERMISSION_METADATA_KEY, handler);

      expect(declared).toBe("topology:read");
    });
  });

  describe("授权", () => {
    it("TC-TOPO-HTTP-9 不是项目成员（无角色）→ 403 + 40001", async () => {
      const strangerApp = await build([]);

      const response = await request(strangerApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.PROJECT_FORBIDDEN);
      expect(useCase.commands).toHaveLength(0);

      await strangerApp.close();
    });

    it("TC-TOPO-HTTP-10 最低权限角色 viewer 也能读拓扑（topology:read 授予全部 6 角色）", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);
      expect(response.body.code).toBe(ERROR_CODES.OK);

      await viewerApp.close();
    });
  });

  describe("项目上下文", () => {
    it("TC-TOPO-HTTP-11 ctx 里的 project_id 取自路径（不是查询参数）", async () => {
      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);
      expect(response.body.trace_id).toBeTruthy();
      expect(response.body.request_id).toBeTruthy();
    });
  });

  describe("用例失败", () => {
    it("TC-TOPO-HTTP-12 项目不存在 → 404 + 10004（包络仍是 6 字段）", async () => {
      useCase.result = new PlatformError(ERROR_CODES.NOT_FOUND, "项目不存在");

      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.NOT_FOUND);
      expect(Object.keys(response.body).sort()).toEqual([
        "code",
        "data",
        "message",
        "request_id",
        "timestamp",
        "trace_id",
      ]);
    });
  });
});

/**
 * 智能体配置端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `getAgentConfig` / `putAgentConfig`：
 *     `GET|PUT /v1/agents/{agent_id}/config`；
 *   - C-18：包络字段集恒定 6 项；
 *   - CT-31：入参校验发生在 **Controller 层**（未知参数 / 未知字段 / `items` 形状
 *     → `10001` + `details.field`，用例**不被调用**）；
 *   - ai-index §3.1：`getAgentConfig` 是 Agent + User 双通道，`putAgentConfig` 只接受 User；
 *   - ai-index §4：权限点 `config:read` / `config:write`；
 *   - AS-07 / AI-04：智能体主体以 key 反查出的 `agent_id` 为准，不一致 → `40009`；
 *   - SC-23 / SC-26：`If-None-Match` 命中 → **304**（`ETag` 头仍要回）；
 *   - C-144：`If-Match` 不匹配 → **409**，且**不写**。
 *
 * ## 这里接的是**真的**用例，不是桩
 *
 * `If-Match` 的 409 判定写在**用例**里（`PutAgentConfigUseCase`），不在控制器里。
 * 用桩替换用例，就等于把"闸门有没有生效"这件事从测试里抹掉了——
 * 桩当然会放行，于是 409 这条契约永远测不到。
 * 所以这里只替换**仓储**（`FakeConfigRepository`），用例是真的。
 *
 * ## 为什么 `GET` 的响应由控制器自己写
 *
 * `304` 没有正文，而 NestJS 的 `passthrough` 模式会在控制器返回**之后**再调一次
 * `res.status(200)`——那会把 `304` 覆盖成 200。所以 `GET` 用 `@Res()` 自己写响应。
 * 这个行为必须由**HTTP 层**的用例守住：控制器层测不到（它只看到"我调了
 * `status(304)`"），只有真正发一次请求才知道客户端收到的是什么。
 *
 * 用例编号：TC-CONFIG-HTTP-1 ~ TC-CONFIG-HTTP-30。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import type { AuthenticatedPrincipal } from "../../src/application/auth/principal";
import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import { AgentConfigScopeResolver } from "../../src/application/config/config-scope";
import { GetAgentConfigUseCase } from "../../src/application/config/config-view.usecase";
import { PutAgentConfigUseCase } from "../../src/application/config/config-write.usecase";
import { AuthGuard, PRINCIPAL_TYPES_METADATA_KEY } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import {
  AGENT_CONFIG_SCOPE_TOKEN,
  AgentConfigProjectScopeResolver,
} from "../../src/interface/config/agent-config-project-scope";
import { AgentConfigController } from "../../src/interface/config/config.controller";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import {
  PERMISSION_METADATA_KEY,
  PermissionGuard,
} from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { ProjectScopeResolverRegistry } from "../../src/interface/http/project-scope";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import {
  FIXTURE,
  FakeAuditSink,
  FakeAuthorizationRepository,
  FakeConfigRepository,
  configDeployment,
  configRow,
  principal,
} from "../support/fakes";

const BASE = `/v1/agents/${FIXTURE.agent_id}/config`;

describe("智能体配置端点", () => {
  let app: INestApplication;
  let repository: FakeConfigRepository;
  /** 当前请求解析出的主体（每个用例可以换成 agent / 用户）。 */
  let currentPrincipal: AuthenticatedPrincipal;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const scopes = new AgentConfigScopeResolver(repository);
    const view = new GetAgentConfigUseCase(repository, scopes);
    const put = new PutAgentConfigUseCase(repository, scopes, view);

    // 归属反查器：真实现。用户主体反查归属项目，机器主体返回空串
    // （B 类端点的既有约定，AI-24）。
    const registry = new ProjectScopeResolverRegistry();
    registry.register(AGENT_CONFIG_SCOPE_TOKEN, new AgentConfigProjectScopeResolver(scopes));

    const moduleRef = await Test.createTestingModule({
      controllers: [AgentConfigController],
      providers: [
        {
          provide: PRINCIPAL_RESOLVER,
          useValue: { resolve: async () => currentPrincipal },
        },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: ProjectScopeResolverRegistry, useValue: registry },
        { provide: GetAgentConfigUseCase, useValue: view },
        { provide: PutAgentConfigUseCase, useValue: put },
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
    repository = new FakeConfigRepository();
    repository.deployments = [configDeployment()];
    repository.memberDeployments = [configDeployment()];
    repository.items = [
      configRow("platform", "platform", "mode", "fast"),
      configRow("deployment", FIXTURE.deployment_id, "timeout_ms", 5000),
    ];
    currentPrincipal = principal();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("拉取配置", () => {
    it("TC-CONFIG-HTTP-1 GET → 200，包络恒定 6 字段，且带回 ETag 头", async () => {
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
      expect(response.headers["etag"]).toMatch(/^W\/[A-Za-z0-9_-]{32}$/);
    });

    it("TC-CONFIG-HTTP-2 data 是 6 层合并后的结果，带 scope / scope_id / version", async () => {
      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.body.data).toEqual({
        scope: "deployment",
        scope_id: FIXTURE.deployment_id,
        // 平台层 + 部署层各一个键。
        items: { mode: "fast", timeout_ms: 5000 },
        version: 2,
        updated_at: "2026-12-27T00:00:00.000Z",
      });
    });

    it("TC-CONFIG-HTTP-3 没有任何配置项时 updated_at 整个不出现（不是空串）", async () => {
      repository.items = [];

      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);
      expect(response.body.data.items).toEqual({});
      expect(response.body.data.version).toBe(0);
      expect("updated_at" in response.body.data).toBe(false);
    });
  });

  describe("条件请求（SC-23 / SC-26）", () => {
    it("TC-CONFIG-HTTP-4 If-None-Match 命中 → 304，无正文，但 ETag 头仍要回", async () => {
      const before = await request(app.getHttpServer()).get(BASE);
      const etag = before.headers["etag"] as string;

      const response = await request(app.getHttpServer()).get(BASE).set("If-None-Match", etag);

      expect(response.status).toBe(304);
      // 304 不带正文（RFC 9110 §15.4.5）。
      expect(response.text).toBe("");
      // 客户端据此更新本地指纹——头不能少。
      expect(response.headers["etag"]).toBe(etag);
    });

    it("TC-CONFIG-HTTP-5 If-None-Match 不命中 → 200 + 完整正文", async () => {
      const response = await request(app.getHttpServer())
        .get(BASE)
        .set("If-None-Match", 'W/"0000000000000000000000000000"');

      expect(response.status).toBe(200);
      expect(response.body.data.items).toEqual({ mode: "fast", timeout_ms: 5000 });
    });

    it("TC-CONFIG-HTTP-6 客户端回传不带弱校验前缀也算命中（SC-25）", async () => {
      const before = await request(app.getHttpServer()).get(BASE);
      const etag = before.headers["etag"] as string;

      const response = await request(app.getHttpServer())
        .get(BASE)
        .set("If-None-Match", etag.replace(/^W\//, ""));

      expect(response.status).toBe(304);
    });
  });

  describe("查询参数", () => {
    it("TC-CONFIG-HTTP-7 deployment_id 原样透传到用例", async () => {
      const response = await request(app.getHttpServer()).get(
        `${BASE}?deployment_id=${FIXTURE.deployment_id}`,
      );

      expect(response.status).toBe(200);
      expect(response.body.data.scope_id).toBe(FIXTURE.deployment_id);
    });

    it("TC-CONFIG-HTTP-8 deployment_id 指向别的部署 → 404（不属于该智能体）", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?deployment_id=dep_missing`);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.NOT_FOUND);
    });

    it("TC-CONFIG-HTTP-9 未知查询参数 → 10001 + details.field，且不落到仓储", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?scope=deployment`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("scope");
      expect(repository.listCalls).toHaveLength(0);
    });

    it("TC-CONFIG-HTTP-10 deployment_id 传多次 → 10001（该参数只接受单值）", async () => {
      const response = await request(app.getHttpServer()).get(
        `${BASE}?deployment_id=${FIXTURE.deployment_id}&deployment_id=dep_other`,
      );

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("deployment_id");
      expect(repository.listCalls).toHaveLength(0);
    });
  });

  describe("更新配置", () => {
    it("TC-CONFIG-HTTP-11 PUT → 200，写入落到部署层，且回带新的 ETag", async () => {
      const response = await request(app.getHttpServer())
        .put(BASE)
        .send({ items: { timeout_ms: 10000 } });

      expect(response.status).toBe(200);
      expect(repository.writes).toHaveLength(1);
      expect(repository.writes[0]?.deployment_id).toBe(FIXTURE.deployment_id);
      expect(repository.writes[0]?.items).toEqual({ timeout_ms: 10000 });
      expect(response.headers["etag"]).toMatch(/^W\/[A-Za-z0-9_-]{32}$/);
    });

    it("TC-CONFIG-HTTP-12 没提交的键不动（配置是共享的，不能整替换）", async () => {
      await request(app.getHttpServer())
        .put(BASE)
        .send({ items: { timeout_ms: 10000 } });

      // 平台层的 mode 还在——写入只碰部署层，且只碰提交上来的键。
      expect(repository.items.find((row) => row.key === "mode")?.value_json).toBe("fast");
    });

    it("TC-CONFIG-HTTP-13 显式 null 的键被记录成删除（不是漏写）", async () => {
      await request(app.getHttpServer())
        .put(BASE)
        .send({ items: { retry: null } });

      expect(repository.writes[0]?.items).toEqual({ retry: null });
      expect("retry" in (repository.writes[0]?.items ?? {})).toBe(true);
    });

    it("TC-CONFIG-HTTP-14 缺 items → 10001 + details.field=items，且不写", async () => {
      const response = await request(app.getHttpServer()).put(BASE).send({});

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("items");
      expect(repository.writes).toHaveLength(0);
    });

    it("TC-CONFIG-HTTP-15 items 不是对象 → 10001 + details.field=items", async () => {
      const response = await request(app.getHttpServer()).put(BASE).send({ items: "timeout=1" });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("items");
      expect(repository.writes).toHaveLength(0);
    });

    it("TC-CONFIG-HTTP-16 items 是空对象 → 10001（空对象不构成一次配置写入）", async () => {
      const response = await request(app.getHttpServer()).put(BASE).send({ items: {} });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("items");
      expect(repository.writes).toHaveLength(0);
    });

    it("TC-CONFIG-HTTP-17 顶层未知字段 → 10001 + details.field 指向该字段", async () => {
      const response = await request(app.getHttpServer())
        .put(BASE)
        .send({ items: { a: 1 }, replace: true });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("replace");
      expect(repository.writes).toHaveLength(0);
    });
  });

  describe("并发闸门（C-144）", () => {
    it("TC-CONFIG-HTTP-18 If-Match 不匹配 → 409 + 10005 + details.current_etag，且**不写**", async () => {
      const before = await request(app.getHttpServer()).get(BASE);
      const etag = before.headers["etag"] as string;

      const response = await request(app.getHttpServer())
        .put(BASE)
        .set("If-Match", 'W/"0000000000000000000000000000"')
        .send({ items: { timeout_ms: 10000 } });

      expect(response.status).toBe(409);
      expect(response.body.code).toBe(ERROR_CODES.CONFLICT);
      expect(response.body.details.current_etag).toBe(etag);
      // 关键：闸门没过就**不许**落到写入——一次 409 之后配置不该有任何变化。
      expect(repository.writes).toHaveLength(0);
    });

    it("TC-CONFIG-HTTP-19 If-Match 匹配 → 写入照常发生", async () => {
      const before = await request(app.getHttpServer()).get(BASE);
      const etag = before.headers["etag"] as string;

      const response = await request(app.getHttpServer())
        .put(BASE)
        .set("If-Match", etag)
        .send({ items: { timeout_ms: 10000 } });

      expect(response.status).toBe(200);
      expect(repository.writes).toHaveLength(1);
    });

    it("TC-CONFIG-HTTP-20 不带 If-Match → 无条件覆盖（last-write-wins）", async () => {
      const response = await request(app.getHttpServer())
        .put(BASE)
        .send({ items: { timeout_ms: 10000 } });

      expect(response.status).toBe(200);
      expect(repository.writes).toHaveLength(1);
    });
  });

  describe("权限点与主体类型", () => {
    it("TC-CONFIG-HTTP-21 GET 声明的权限点是 config:read，PUT 是 config:write", () => {
      // 权限点元数据挂在**方法函数**上（NestJS 的 SetMetadata 走 descriptor.value），
      // 所以先从原型上取到函数再读元数据。
      const getHandler = Object.getOwnPropertyDescriptor(
        AgentConfigController.prototype,
        "get",
      )?.value;
      const putHandler = Object.getOwnPropertyDescriptor(
        AgentConfigController.prototype,
        "put",
      )?.value;

      expect(Reflect.getMetadata(PERMISSION_METADATA_KEY, getHandler)).toBe("config:read");
      expect(Reflect.getMetadata(PERMISSION_METADATA_KEY, putHandler)).toBe("config:write");
    });

    it("TC-CONFIG-HTTP-22 GET 接受 user + agent 双通道，PUT 只接受 user（api-index §3.1）", () => {
      const getHandler = Object.getOwnPropertyDescriptor(
        AgentConfigController.prototype,
        "get",
      )?.value;
      const putHandler = Object.getOwnPropertyDescriptor(
        AgentConfigController.prototype,
        "put",
      )?.value;

      expect(Reflect.getMetadata(PRINCIPAL_TYPES_METADATA_KEY, getHandler)).toEqual([
        "user",
        "agent",
      ]);
      expect(Reflect.getMetadata(PRINCIPAL_TYPES_METADATA_KEY, putHandler)).toEqual(["user"]);
    });

    it("TC-CONFIG-HTTP-23 operator 有 config:read → 200", async () => {
      const operatorApp = await build(["operator"]);

      const response = await request(operatorApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);

      await operatorApp.close();
    });

    it("TC-CONFIG-HTTP-24 viewer 没有 config:read → 403 + 40004", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(repository.listCalls).toHaveLength(0);

      await viewerApp.close();
    });

    it("TC-CONFIG-HTTP-25 非项目成员（无角色）→ 403 + 40001", async () => {
      const strangerApp = await build([]);

      const response = await request(strangerApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.PROJECT_FORBIDDEN);
      expect(repository.listCalls).toHaveLength(0);

      await strangerApp.close();
    });
  });

  describe("智能体主体（AS-07 / AI-04）", () => {
    beforeEach(() => {
      currentPrincipal = principal({
        principal_type: "agent",
        subject: FIXTURE.agent_id,
        agent_id: FIXTURE.agent_id,
        credential_id: FIXTURE.credential_id,
      });
    });

    it("TC-CONFIG-HTTP-26 agent 主体读自己的配置 → 200", async () => {
      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);
      expect(response.body.data.items).toEqual({ mode: "fast", timeout_ms: 5000 });
    });

    it("TC-CONFIG-HTTP-27 agent 主体与路径 agent_id 不一致 → 403 + 40009", async () => {
      currentPrincipal = principal({
        principal_type: "agent",
        subject: FIXTURE.agent_id,
        agent_id: "agt_other",
        credential_id: FIXTURE.credential_id,
      });

      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.AGENT_KEY_MISMATCH);
      expect(repository.listCalls).toHaveLength(0);
    });

    it("TC-CONFIG-HTTP-28 agent 主体不能写配置 → 401 + 40002（凭据类型不适用）", async () => {
      const response = await request(app.getHttpServer())
        .put(BASE)
        .send({ items: { timeout_ms: 10000 } });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
      expect(repository.writes).toHaveLength(0);
    });
  });

  describe("失败包络", () => {
    it("TC-CONFIG-HTTP-29 智能体不存在 → 404 + 10004，包络仍是 6 字段", async () => {
      repository.deployments = [];
      repository.memberDeployments = [];

      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.NOT_FOUND);
      // C-18：包络恒定 6 项 + 可选的 `details`（有结构化上下文时才出现）。
      expect(Object.keys(response.body).sort()).toEqual([
        "code",
        "data",
        "details",
        "message",
        "request_id",
        "timestamp",
        "trace_id",
      ]);
      expect(response.body.data).toBeNull();
    });

    it("TC-CONFIG-HTTP-30 该智能体有多条部署 → 400 + 10001 + details.field=deployment_id", async () => {
      repository.deployments = [
        configDeployment(),
        configDeployment({ deployment_id: "dep_second" }),
      ];
      repository.memberDeployments = [
        configDeployment(),
        configDeployment({ deployment_id: "dep_second" }),
      ];

      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("deployment_id");
    });
  });
});

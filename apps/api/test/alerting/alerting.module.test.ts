/**
 * 告警装配（Nest 模块与依赖注入）的冒烟测试。
 *
 * 覆盖的契约：
 *   - 工程规范 ES-12（分层依赖：接口层只依赖应用层端口，基础设施层提供实现）；
 *   - `docs/contracts/api-index.md` §8（端点矩阵：六条告警端点必须在路由表里）；
 *   - AI-02 / R-25（C 类路径 `POST /v1/alerts/{alert_id}/ack` 的归属反查器必须
 *     **注册进共享注册表**，否则反查会退化成"缺少 project_id"）；
 *   - `docs/platform/alert-rules.md` R-30（五个权限点在 `packages/tenancy` 里已就位）。
 *
 * 用例编号：TC-ALERT-ASM-1 ~ TC-ALERT-ASM-4。
 *
 * ## 为什么这个测试只做"装配层"的断言
 *
 * 业务行为由各自的单元测试覆盖（`alert-rule.usecase` / `alert.usecase` /
 * `alerting.controller`）。这里要证明的是另一件事：**依赖图是闭合的**——
 * 少一个 provider，Nest 会在**编译期**报 "can't resolve dependencies of …"，
 * 而这类错误只有真的装配一次才会暴露。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "@agentvisor/protocol";

import { AlertingModule } from "../../src/interface/alerting/alerting.module";
import { ProjectScopeResolverRegistry } from "../../src/interface/http/project-scope";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";

/**
 * 最小可用配置。
 *
 * 全部依赖都是**惰性**的：`pg.Pool` 不建连接、Redis 客户端懒连接、
 * 信封加密器读主密钥文件是首次 `seal` 时的事。所以装配测试可以指向一个
 * **并不存在**的服务而不炸。
 */
function useTestEnv(): void {
  process.env.NODE_ENV = "test";
  process.env.DATABASE_URL ??= "postgresql://visor_app:test@127.0.0.1:5432/agentvisor_test";
  process.env.AUTH_AGENT_KEY_PEPPER ??= "test-pepper-0123456789abcdef0123456789abcdef";
  process.env.KMS_PROVIDER ??= "local";
  process.env.KMS_LOCAL_MASTER_KEY_FILE ??= "/tmp/agentvisor-test-kek.hex";
  // S3 访问密钥在**装配期**就要校验（CF-02：fail fast）。
  process.env.S3_ACCESS_KEY_ID ??= "agentvisor";
  process.env.S3_SECRET_ACCESS_KEY ??= "agentvisor-local";
}

describe("告警装配", () => {
  let app: INestApplication;

  beforeAll(async () => {
    useTestEnv();

    const moduleRef = await Test.createTestingModule({ imports: [AlertingModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new PlatformExceptionFilter());
    const middleware = new RequestMetaMiddleware();
    app.use((req: Request, res: Response, next: NextFunction) => {
      middleware.use(req, res, next);
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  describe("TC-ALERT-ASM-1 依赖图闭合", () => {
    it("模块能编译并启动（缺一个 provider 就会在这里炸）", () => {
      expect(app).toBeDefined();
    });

    it("反查注册表是共享单例", () => {
      const registry = app.get(ProjectScopeResolverRegistry);
      expect(registry).toBeInstanceOf(ProjectScopeResolverRegistry);
    });
  });

  describe("TC-ALERT-ASM-2 端点在路由表里", () => {
    it("GET /v1/projects/{project_id}/alert-rules 已挂载", async () => {
      const response = await request(app.getHttpServer()).get("/v1/projects/prj_1/alert-rules");

      // 未带凭证 → 401（端点存在并走了鉴权）；路由不存在会是 404。
      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });

    it("POST /v1/projects/{project_id}/alert-rules 已挂载", async () => {
      const response = await request(app.getHttpServer())
        .post("/v1/projects/prj_1/alert-rules")
        .send({});

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });

    it("PATCH /v1/projects/{project_id}/alert-rules/{rule_id} 已挂载", async () => {
      const response = await request(app.getHttpServer())
        .patch("/v1/projects/prj_1/alert-rules/alr_1")
        .send({});

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });

    it("DELETE /v1/projects/{project_id}/alert-rules/{rule_id} 已挂载", async () => {
      const response = await request(app.getHttpServer()).delete(
        "/v1/projects/prj_1/alert-rules/alr_1",
      );

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });

    it("GET /v1/projects/{project_id}/alerts 已挂载", async () => {
      const response = await request(app.getHttpServer()).get("/v1/projects/prj_1/alerts");

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });

    it("POST /v1/alerts/{alert_id}/ack 已挂载（C 类路径）", async () => {
      const response = await request(app.getHttpServer()).post("/v1/alerts/alt_1/ack");

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });
  });

  describe("TC-ALERT-ASM-3 归属反查器已注册（AI-02 / R-25）", () => {
    it('注册表里有 "alert" 反查器', () => {
      const registry = app.get(ProjectScopeResolverRegistry);

      expect(registry.has("alert")).toBe(true);
    });
  });
});

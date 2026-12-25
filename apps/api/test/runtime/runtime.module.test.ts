/**
 * 运行时装配（Nest 模块与依赖注入）的冒烟测试。
 *
 * 覆盖的契约：
 *   - 工程规范 ES-12（分层依赖：接口层只依赖应用层端口，基础设施层提供实现）；
 *   - `docs/contracts/api-index.md` §2（端点矩阵：四条运行期端点必须在路由表里）；
 *   - AI-02（C 类路径的归属反查器必须**注册进共享注册表**，否则反查会退化成
 *     "缺少 project_id"）；
 *   - `docs/engineering/deployment-topology.md` §1（本地由 api 进程内的轮询器
 *     执行异步任务；生产由 `worker-task` 承担时 api 侧关掉轮询）。
 *
 * 用例编号：TC-ASM-1 ~ TC-ASM-4。
 *
 * ## 为什么这个测试只做"装配层"的断言
 *
 * 业务行为由各自的单元测试覆盖（`runtime-invoke` / `runtime-stream` /
 * `runtime-task` / `task-poller` …）。这里要证明的是另一件事：
 * **依赖图是闭合的**——少一个 provider，Nest 会在**编译期**报
 * "can't resolve dependencies of …"，而这类错误只有真的装配一次才会暴露。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "@agentvisor/protocol";

import { ProjectScopeResolverRegistry } from "../../src/interface/http/project-scope";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { RuntimeModule } from "../../src/interface/runtime/runtime.module";
import { TaskPollerScheduler } from "@agentvisor/task-runtime/infrastructure";

/**
 * 最小可用配置。
 *
 * 全部依赖都是**惰性**的：`pg.Pool` 不建连接、Redis 客户端懒连接、
 * 信封加密器读主密钥文件是首次 `seal` 时的事、S3 只在上传时才发请求。
 * 所以装配测试可以指向一个**并不存在**的服务而不炸。
 */
function useTestEnv(): void {
  process.env.NODE_ENV = "test";
  // 平台内部服务间令牌（api / worker-task 装配宿主客户端时必填）。
  process.env.AUTH_INTERNAL_TOKEN ??= "test-internal-token";
  process.env.DATABASE_URL ??= "postgresql://visor_app:test@127.0.0.1:5432/agentvisor_test";
  process.env.AUTH_AGENT_KEY_PEPPER ??= "test-pepper-0123456789abcdef0123456789abcdef";
  process.env.KMS_PROVIDER ??= "local";
  process.env.KMS_LOCAL_MASTER_KEY_FILE ??= "/tmp/agentvisor-test-kek.hex";
  // S3 访问密钥在**装配期**就要校验（CF-02：fail fast）。
  process.env.S3_ACCESS_KEY_ID ??= "agentvisor";
  process.env.S3_SECRET_ACCESS_KEY ??= "agentvisor-local";
}

describe("运行时装配", () => {
  let app: INestApplication;

  beforeAll(async () => {
    useTestEnv();
    // 装配测试不该有定时器在跑（否则会对着并不存在的数据库反复重试）。
    // 轮询开关的两种行为由 TC-ASM-4 覆盖。
    process.env["PLATFORM_TASK_POLLER_ENABLED"] = "false";

    const moduleRef = await Test.createTestingModule({ imports: [RuntimeModule] }).compile();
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

  describe("TC-ASM-1 依赖图闭合", () => {
    it("模块能编译并启动（缺一个 provider 就会在这里炸）", () => {
      expect(app).toBeDefined();
    });

    it("用例与实现都拿到了实例（不是 undefined）", () => {
      const registry = app.get(ProjectScopeResolverRegistry);
      expect(registry).toBeInstanceOf(ProjectScopeResolverRegistry);
    });
  });

  describe("TC-ASM-2 端点在路由表里", () => {
    it("POST /v1/projects/{project_id}/agents/{agent_id}/invoke 已挂载", async () => {
      const response = await request(app.getHttpServer())
        .post("/v1/projects/prj_1/agents/agt_1/invoke")
        .send({ capability: "review", input: {} });

      // 未带凭证 → 401（端点存在并走了鉴权）；路由不存在会是 404。
      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });

    it("POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream 已挂载", async () => {
      const response = await request(app.getHttpServer())
        .post("/v1/projects/prj_1/agents/agt_1/invoke/stream")
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });

    it("GET /v1/tasks/{task_id} 已挂载", async () => {
      const response = await request(app.getHttpServer()).get("/v1/tasks/tsk_1");

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });

    it("POST /v1/tasks/{task_id}/cancel 已挂载", async () => {
      const response = await request(app.getHttpServer()).post("/v1/tasks/tsk_1/cancel");

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });
  });

  describe("TC-ASM-3 归属反查器已注册（AI-02）", () => {
    it('注册表里有 "task" 反查器', () => {
      const registry = app.get(ProjectScopeResolverRegistry);

      expect(registry.has("task")).toBe(true);
    });
  });
});

describe("运行时装配·轮询开关", () => {
  afterEach(() => {
    jest.useRealTimers();
    delete process.env["PLATFORM_TASK_POLLER_ENABLED"];
  });

  describe("TC-ASM-4 轮询器开关", () => {
    it("PLATFORM_TASK_POLLER_ENABLED=false 时调度器是关的", async () => {
      useTestEnv();
      process.env["PLATFORM_TASK_POLLER_ENABLED"] = "false";

      const moduleRef = await Test.createTestingModule({ imports: [RuntimeModule] }).compile();
      const instance = moduleRef.createNestApplication();
      await instance.init();

      const scheduler = instance.get(TaskPollerScheduler);
      expect(scheduler.enabled).toBe(false);

      await instance.close();
    });

    it("PLATFORM_TASK_POLLER_ENABLED=true 时调度器是开的", async () => {
      useTestEnv();
      process.env["PLATFORM_TASK_POLLER_ENABLED"] = "true";

      const moduleRef = await Test.createTestingModule({ imports: [RuntimeModule] }).compile();
      const instance = moduleRef.createNestApplication();
      await instance.init();

      const scheduler = instance.get(TaskPollerScheduler);
      expect(scheduler.enabled).toBe(true);

      await instance.close();
    });
  });
});

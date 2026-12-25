import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "@agentvisor/protocol";
import { AppModule } from "../src/app.module";
import { PlatformExceptionFilter } from "../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../src/interface/http/request-meta.middleware";

/**
 * `agentvisor-api` 的 HTTP 契约冒烟测试。
 *
 * 断言点：探针路径与包络字段集恒定 6 项（C-18），
 * 以及指标查询强制租户作用域（C-29 / C-30）。
 */
describe("agentvisor-api", () => {
  let app: INestApplication;

  beforeAll(async () => {
    // `AppModule` 装配了 `InfrastructureModule`，其 provider 工厂在**编译期**
    // 就要求配置可用（CF-02：配置缺失要 fail fast，而不是等第一个请求）。
    // 这里补一份测试用的最小配置：连接串指向一个**不存在的库**也没关系——
    // `pg.Pool` 是惰性连接，冒烟测试只打 `/healthz`、`/readyz`
    // 与若干条"路由已挂载"的探测请求，一条 SQL 都不会发出去。
    //
    // pepper 必须 ≥ 32 字节（`Argon2AgentKeyIssuer` 的构造期校验）。
    process.env.NODE_ENV = "test";
    // 平台内部服务间令牌（api / worker-task 装配宿主客户端时必填）。
    process.env.AUTH_INTERNAL_TOKEN ??= "test-internal-token";
    process.env.DATABASE_URL ??= "postgresql://visor_app:test@127.0.0.1:5432/agentvisor_test";
    process.env.AUTH_AGENT_KEY_PEPPER ??= "test-pepper-0123456789abcdef0123456789abcdef";
    // 信封加密器在**装配期**就要校验 KMS 配置（CF-02：fail fast）。
    // 这里用 `local` 提供方 + 一个（此刻并不存在的）主密钥文件路径——
    // 冒烟测试不打任何凭证端点，所以文件永远不会被读。
    process.env.KMS_PROVIDER ??= "local";
    process.env.KMS_LOCAL_MASTER_KEY_FILE ??= "/tmp/agentvisor-test-kek.hex";
    // 对象存储的访问密钥同样在**装配期**校验（`S3TaskResultStore` 的 provider
    // 工厂走 `resolveS3Config`，缺密钥直接抛错——CF-02：fail fast）。
    process.env.S3_ACCESS_KEY_ID ??= "agentvisor";
    process.env.S3_SECRET_ACCESS_KEY ??= "agentvisor-local";
    // 轮询器关掉：冒烟测试不该有定时器在跑（否则会对着并不存在的数据库重试）。
    process.env.PLATFORM_TASK_POLLER_ENABLED = "false";

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // 与 `main.ts` 的装配顺序保持一致（装配顺序见 main.ts 顶部的说明）：
    //   ② 链路标识中间件 → ③ 全局异常过滤器。
    // 少了过滤器，`PlatformError` 会走 Nest 的默认出口，变成 500 而不是
    // 「非 2xx + 恒定 6 字段包络」——那就不是在测产品契约了。
    const metaMiddleware = new RequestMetaMiddleware();
    app.use((req: Request, res: Response, next: NextFunction) => {
      metaMiddleware.use(req, res, next);
    });
    app.useGlobalFilters(new PlatformExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("GET /healthz 返回成功包络", async () => {
    const response = await request(app.getHttpServer()).get("/healthz").expect(200);
    expect(response.body.code).toBe(ERROR_CODES.OK);
    expect(response.body.data).toEqual({ status: "ok", service: "agentvisor-api" });
    expect(Object.keys(response.body).sort()).toEqual([
      "code",
      "data",
      "message",
      "request_id",
      "timestamp",
      "trace_id",
    ]);
  });

  it("GET /readyz 返回成功包络（就绪探针，与部署拓扑 §3 一致）", async () => {
    const response = await request(app.getHttpServer()).get("/readyz").expect(200);
    expect(response.body.code).toBe(ERROR_CODES.OK);
    expect(response.body.data.status).toBe("ok");
  });

  it("GET /v1/metrics/query 已不存在（契约外的孤儿路径必须消失）", async () => {
    const response = await request(app.getHttpServer()).get("/v1/metrics/query");
    expect(response.status).toBe(404);
  });

  /**
   * 观测读侧路由**已挂载**的冒烟断言。
   *
   * 不带任何凭据 → `401 40002`（`AuthGuard` 在业务代码之前就拒了）。
   * 断言的是"路由存在且被鉴权链覆盖"，不是业务结果——业务结果由各自的
   * 控制器测试覆盖。
   *
   * 路由写错（比如漏了 `project_id` 段）时，Nest 会返回 `404`，
   * 这里就会挂掉——这正是这条断言的目的：**路径与契约同源**。
   */
  it("观测读侧的四个路由已挂载且被鉴权链覆盖", async () => {
    const paths = [
      "/v1/projects/prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8/calls",
      "/v1/calls/tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      "/v1/projects/prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8/audit-events",
      "/v1/projects/prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8/agents/agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8/metrics",
    ];
    for (const path of paths) {
      const response = await request(app.getHttpServer()).get(path);
      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    }
  });
});

/**
 * 调用端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `invokeAgent` / `invokeAgentStream`：
 *     `POST /v1/projects/{project_id}/agents/{agent_id}/invoke` 与
 *     `POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream`；
 *   - `InvokeRequest`：`additionalProperties: false`——未知字段必须被拒（`10001`）；
 *   - C-18：包络字段集恒定 6 项；
 *   - api-index §8：权限点 `agent:invoke` / `agent:invoke_stream`；
 *   - C-70：幂等键走**请求头**（`Idempotency-Key` 优先于 `options.idempotency_key`）；
 *   - stream-async §10.1：异步受理体 `data` 恒为 `{task_id, status, poll_url}` 三项；
 *   - stream-async §5.1：客户端断开 → 向智能体投递取消信号。
 *
 * 用例编号：TC-INVOKE-HTTP-1 ~ TC-INVOKE-HTTP-8、TC-STREAM-HTTP-1 ~ TC-STREAM-HTTP-5。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { request as httpRequest } from "node:http";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import {
  InvokeAgentUseCase,
  type InvokeAgentCommand,
  type InvokeAgentResult,
} from "../../src/application/runtime/invoke-agent.usecase";
import {
  StreamInvokeAgentUseCase,
  type StreamInvocationOutcome,
  type StreamMessage,
} from "../../src/application/runtime/stream-invoke.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { InvokeController } from "../../src/interface/runtime/invoke.controller";
import { FIXTURE, FakeAuditSink, FakeAuthorizationRepository, principal } from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/agents/${FIXTURE.agent_id}`;

/** 同步调用用例的假实现。 */
class StubInvokeUseCase {
  readonly calls: InvokeAgentCommand[] = [];
  result: InvokeAgentResult | Error = { kind: "sync", data: { ok: true } };

  async execute(command: InvokeAgentCommand): Promise<InvokeAgentResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 流式调用用例的假实现。 */
class StubStreamUseCase {
  readonly calls: { agent_id: string; capability: string }[] = [];
  /** 转发给客户端的事件序列。 */
  events: StreamMessage[] = [
    { event: "start", data: { trace_id: "tr_x", span_id: "sp_x", capability: "review" } },
    { event: "delta", data: { trace_id: "tr_x", span_id: "sp_x", seq: 1, content: "你好" } },
    { event: "end", data: { trace_id: "tr_x", span_id: "sp_x", finish_reason: "stop" } },
  ];
  /** 开流失败时抛出的异常。 */
  failure: Error | null = null;
  /** 取消投递次数（客户端断开时 +1）。 */
  cancelCount = 0;
  /**
   * true = 发完 `start` 之后就**挂起**，直到收到取消信号。
   *
   * 断开场景必须挂起：事件流瞬间跑完的话，客户端还没来得及断开，
   * 服务端就已经 `end()` 了——那样测的是"正常收尾"，不是"客户端断开"。
   */
  hang = false;

  async execute(command: {
    agent_id: string;
    capability: string;
  }): Promise<StreamInvocationOutcome> {
    this.calls.push(command);
    if (this.failure !== null) {
      throw this.failure;
    }
    const events = this.events;
    const hang = this.hang;
    // 挂起点的释放器：用闭包变量承载，避免在生成器里别名 `this`
    // （生成器方法的 `this` 是生成器自己，不是桩）。
    let release: (() => void) | null = null;
    return {
      call_id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      messages: {
        async *[Symbol.asyncIterator]() {
          const [first, ...rest] = events;
          if (first !== undefined) {
            yield first;
          }
          if (hang) {
            // 挂起，直到 cancel() 释放。
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          }
          for (const event of rest) {
            yield event;
          }
        },
      },
      cancel: async (): Promise<boolean> => {
        this.cancelCount += 1;
        release?.();
        release = null;
        return true;
      },
    };
  }
}

describe("调用端点", () => {
  let app: INestApplication;
  let invokeUseCase: StubInvokeUseCase;
  let streamUseCase: StubStreamUseCase;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [InvokeController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: InvokeAgentUseCase, useValue: invokeUseCase },
        { provide: StreamInvokeAgentUseCase, useValue: streamUseCase },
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
    invokeUseCase = new StubInvokeUseCase();
    streamUseCase = new StubStreamUseCase();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-INVOKE-HTTP-1 同步调用", () => {
    it("POST .../invoke → 200，包络 6 键，data 是智能体返回的业务数据", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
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
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: { contract_id: "ct_8842" } });

      expect(invokeUseCase.calls).toHaveLength(1);
      expect(invokeUseCase.calls[0]).toMatchObject({
        agent_id: FIXTURE.agent_id,
        capability: "review",
        input: { contract_id: "ct_8842" },
      });
    });
  });

  describe("TC-INVOKE-HTTP-2 异步受理", () => {
    it("options.async=true → 200，data 恒为 {task_id, status, poll_url} 三项", async () => {
      invokeUseCase.result = {
        kind: "async",
        task_id: "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        status: "pending",
        poll_url: "/v1/tasks/tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      };

      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: {}, options: { async: true } });

      expect(response.status).toBe(200);
      expect(Object.keys(response.body.data).sort()).toEqual(["poll_url", "status", "task_id"]);
      expect(response.body.data.status).toBe("pending");
    });
  });

  describe("TC-INVOKE-HTTP-3 幂等键", () => {
    it("Idempotency-Key 请求头透传给用例（C-70）", async () => {
      await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .set("Idempotency-Key", "review-2026-12-12-0001")
        .send({ capability: "review", input: {} });

      expect(invokeUseCase.calls[0]?.idempotency_key).toBe("review-2026-12-12-0001");
    });

    it("请求头优先于 options.idempotency_key", async () => {
      await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .set("Idempotency-Key", "from-header")
        .send({ capability: "review", input: {}, options: { idempotency_key: "from-body" } });

      expect(invokeUseCase.calls[0]?.idempotency_key).toBe("from-header");
    });

    it("没有请求头时回落到 options.idempotency_key", async () => {
      await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: {}, options: { idempotency_key: "from-body" } });

      expect(invokeUseCase.calls[0]?.idempotency_key).toBe("from-body");
    });

    it("两者都没有 → 不传幂等键（undefined）", async () => {
      await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: {} });

      expect(invokeUseCase.calls[0]?.idempotency_key).toBeUndefined();
    });
  });

  describe("TC-INVOKE-HTTP-4 请求体校验", () => {
    it("缺少 capability → 400 + 10001，且不触达用例", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ input: {} });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(invokeUseCase.calls).toHaveLength(0);
    });

    it("未知字段 → 400 + 10001（additionalProperties: false）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: {}, unknown: 1 });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(invokeUseCase.calls).toHaveLength(0);
    });

    it("options 里的未知字段同样被拒", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: {}, options: { unknown: true } });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
    });

    it("input 必须是对象（数组不行）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: [1, 2] });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
    });

    it("请求体不是对象 → 400 + 10001", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .set("Content-Type", "application/json")
        .send(JSON.stringify("not-an-object"));

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
    });
  });

  describe("TC-INVOKE-HTTP-5 失败映射", () => {
    it("智能体不存在 → 404 + 20013", async () => {
      invokeUseCase.result = new PlatformError(ERROR_CODES.AGENT_NOT_FOUND, "智能体不存在");

      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.AGENT_NOT_FOUND);
      expect(response.body.data).toBeNull();
    });

    it("限流 → 429 + 10006", async () => {
      invokeUseCase.result = new PlatformError(ERROR_CODES.RATE_LIMITED, "请求过于频繁");

      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(429);
      expect(response.body.code).toBe(ERROR_CODES.RATE_LIMITED);
    });

    it("未知异常 → 500 + 50001，且不泄漏原始异常信息", async () => {
      invokeUseCase.result = new Error("连接串 postgres://user:pass@host/db 泄漏");

      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(500);
      expect(response.body.code).toBe(ERROR_CODES.INTERNAL_ERROR);
      expect(JSON.stringify(response.body)).not.toContain("postgres://");
    });
  });

  describe("TC-INVOKE-HTTP-6 授权", () => {
    it("viewer 角色 → 403 / 40004，required_action 是 agent:invoke", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("agent:invoke");
      expect(invokeUseCase.calls).toHaveLength(0);

      await viewerApp.close();
    });

    it("operator 角色 → 200（运维角色有 agent:invoke）", async () => {
      const operatorApp = await build(["operator"]);

      const response = await request(operatorApp.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(200);

      await operatorApp.close();
    });
  });

  describe("TC-STREAM-HTTP-1 流式响应", () => {
    it("POST .../invoke/stream → 200 + text/event-stream，事件按序转发", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke/stream`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toContain("text/event-stream");
      expect(response.text).toContain("event: start");
      expect(response.text).toContain("event: delta");
      expect(response.text).toContain("event: end");
      // 事件顺序必须是 start → delta → end。
      expect(response.text.indexOf("event: start")).toBeLessThan(
        response.text.indexOf("event: delta"),
      );
      expect(response.text.indexOf("event: delta")).toBeLessThan(
        response.text.indexOf("event: end"),
      );
    });

    it("每个事件都带 trace_id 与 span_id（C-09）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke/stream`)
        .send({ capability: "review", input: {} });

      const dataLines = response.text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trim());
      expect(dataLines.length).toBeGreaterThan(0);
      for (const line of dataLines) {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        expect(parsed["trace_id"]).toBeDefined();
        expect(parsed["span_id"]).toBeDefined();
      }
    });
  });

  describe("TC-STREAM-HTTP-2 流式失败", () => {
    it("开流前失败 → 正常 HTTP 错误包络（不是 SSE）", async () => {
      streamUseCase.failure = new PlatformError(ERROR_CODES.STREAM_UNSUPPORTED, "能力不支持流式");

      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke/stream`)
        .send({ capability: "review", input: {} });

      // `30007 STREAM_UNSUPPORTED` 的 HTTP 是 **400**（error-codes.yaml 真源）：
      // 调用方请求了一个该能力不支持的模式，属于请求本身的问题。
      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.STREAM_UNSUPPORTED);
      expect(response.body.data).toBeNull();
    });
  });

  describe("TC-STREAM-HTTP-3 客户端断开", () => {
    it("客户端断开 → 向智能体投递取消信号（§5.1）", async () => {
      // 让事件流在 `start` 之后挂起，客户端断开时服务端还在等着。
      streamUseCase.hang = true;

      await app.listen(0);
      const address = app.getHttpServer().address();
      if (address === null || typeof address === "string") {
        throw new Error("拿不到监听端口");
      }

      const client = httpRequest({
        host: "127.0.0.1",
        port: address.port,
        path: `${BASE}/invoke/stream`,
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });

      await new Promise<void>((resolve, _reject) => {
        client.on("response", (res) => {
          res.once("data", () => {
            // 收到第一个事件就断开。
            client.destroy();
            resolve();
          });
        });
        client.on("error", () => {
          // 主动 destroy 会触发 error，忽略即可。
          resolve();
        });
        client.end(JSON.stringify({ capability: "review", input: {} }));
      });

      // 断开事件是异步到达的——**轮询等待**而不是死等一拍：
      // 固定 100 ms 在负载高的 CI 机器上会偶发不够（那正是这条用例偶发变红的原因）。
      // 轮询到"取消信号已投递"为止，最多等 5 s。
      const deadline = Date.now() + 5_000;
      while (streamUseCase.cancelCount === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(streamUseCase.cancelCount).toBeGreaterThan(0);
    });
  });

  describe("TC-STREAM-HTTP-4 授权", () => {
    it("viewer 角色 → 403 / 40004，required_action 是 agent:invoke_stream", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer())
        .post(`${BASE}/invoke/stream`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("agent:invoke_stream");

      await viewerApp.close();
    });
  });

  describe("TC-STREAM-HTTP-5 流式端点的请求体约束", () => {
    it("options.async=true → 400 + 10001（流式与异步互斥）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke/stream`)
        .send({ capability: "review", input: {}, options: { async: true } });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
    });

    it("options.stream=false → 400 + 10001（该端点只承载流式）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke/stream`)
        .send({ capability: "review", input: {}, options: { stream: false } });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
    });
  });
});

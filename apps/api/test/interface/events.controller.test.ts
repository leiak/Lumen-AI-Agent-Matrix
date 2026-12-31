/**
 * 实时事件的**HTTP 表面**测试（上报端点 + 项目事件流端点）。
 *
 * 覆盖的契约：
 *   - openapi `reportAgentEvent`：`POST /v1/agents/{agent_id}/events` → **202**；
 *   - openapi `streamEvents`：`GET /v1/projects/{project_id}/events/stream`
 *     → `text/event-stream`；
 *   - C-18：包络字段集恒定 6 项；失败时 `data === null` 且带 `details`；
 *   - `docs/contracts/api-index.md` §4.5：**AI-35**（白名单与幂等）、
 *     **AI-36**（续传）、**AI-37**（权限、并发与帧格式）；
 *   - AS-03 / AS-07 / AI-04：只接受 `agent` 主体；智能体主体以 key 反查出的
 *     `agent_id` 为准，不一致 → `40009`；
 *   - `docs/platform/console-views.md` §15.2：SSE 的 `data:` 里是**裸事件**，
 *     **不是**统一包络——所以消费方读 `data.event_id`，**不是** `data.data.event_id`。
 *
 * ## 这里接的是**真的**用例
 *
 * 白名单校验在控制器里，幂等键的构造与审计裁剪在用例里，限流与并发额度在用例里。
 * 用桩替换它们，就等于把这些判定从测试里抹掉了。
 * 所以这里只替换**仓储**（`FakeEventRepository`）与**计数器**，控制器与用例都是真的。
 *
 * ## 为什么事件流要注入时钟
 *
 * 事件流是**长连接**：不注入时钟的话，测试要么跑满 `maxDurationMs`，
 * 要么只能靠"取消令牌"硬断——而那测不到"流自然到期"这条路径。
 * 注入可控时钟后，流的每一轮推进都是确定的，测试可以在**毫秒级**跑完整条流。
 *
 * 用例编号：TC-EVENT-HTTP-1 ~ TC-EVENT-HTTP-26。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { request as httpRequest } from "node:http";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "@agentvisor/protocol";
import { FakeInvocationCounter } from "@agentvisor/agent-runtime/testing";
import type { Role } from "@agentvisor/tenancy";

import type { AuthenticatedPrincipal } from "../../src/application/auth/principal";
import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import { ProjectEventStreamUseCase } from "../../src/application/events/project-event-stream.usecase";
import { ReportAgentEventUseCase } from "../../src/application/events/report-agent-event.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { AgentEventController } from "../../src/interface/events/agent-event.controller";
import { ProjectEventStreamController } from "../../src/interface/events/project-event-stream.controller";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import {
  FIXTURE,
  FakeAuditSink,
  FakeAuthorizationRepository,
  FakeEventRepository,
  principal,
  storedEvent,
} from "../support/fakes";

const AGENT_BASE = `/v1/agents/${FIXTURE.agent_id}/events`;
const STREAM_BASE = `/v1/projects/${FIXTURE.project_id}/events/stream`;

/** 智能体主体。 */
function agentPrincipal(agentId: string = FIXTURE.agent_id): AuthenticatedPrincipal {
  return principal({
    principal_type: "agent",
    agent_id: agentId,
    credential_id: "cred_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  });
}

/** 可控时钟：测试自己推进时间，流的每一轮都是确定的。 */
function testClock(start = Date.parse("2026-12-27T00:00:00.000Z")) {
  let current = start;
  return {
    now: (): Date => new Date(current),
    sleep: async (ms: number): Promise<void> => {
      current += ms;
    },
  };
}

/** 事件流用例的可调参数。 */
interface StreamTuning {
  projectQps?: number;
  maxStreamConnections?: number;
  pollIntervalMs?: number;
  batchSize?: number;
  keepAliveMs?: number;
  maxDurationMs?: number;
}

interface Harness {
  readonly app: INestApplication;
  readonly repository: FakeEventRepository;
  readonly counters: FakeInvocationCounter;
}

describe("实时事件端点", () => {
  let currentPrincipal: AuthenticatedPrincipal;
  let repository: FakeEventRepository;
  let counters: FakeInvocationCounter;

  const build = async (
    roles: Role[] = ["project_owner"],
    tuning: StreamTuning = {},
    useRealClock = false,
  ): Promise<Harness> => {
    repository = new FakeEventRepository();
    counters = new FakeInvocationCounter();

    const reportUseCase = new ReportAgentEventUseCase(repository);
    const clock = testClock();
    const streamUseCase = new ProjectEventStreamUseCase(repository, counters, {
      projectQps: tuning.projectQps ?? 100,
      maxStreamConnections: tuning.maxStreamConnections ?? 50,
      rateWindowSeconds: 1,
      pollIntervalMs: tuning.pollIntervalMs ?? 10,
      batchSize: tuning.batchSize ?? 100,
      keepAliveMs: tuning.keepAliveMs ?? 15_000,
      maxDurationMs: tuning.maxDurationMs ?? 200,
      ...(useRealClock ? {} : { now: clock.now, sleep: clock.sleep }),
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [AgentEventController, ProjectEventStreamController],
      providers: [
        {
          provide: PRINCIPAL_RESOLVER,
          useValue: { resolve: async () => currentPrincipal },
        },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: ReportAgentEventUseCase, useValue: reportUseCase },
        { provide: ProjectEventStreamUseCase, useValue: streamUseCase },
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
    return { app: instance, repository, counters };
  };

  beforeEach(() => {
    currentPrincipal = agentPrincipal();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  let harness: Harness;

  describe("TC-EVENT-HTTP-1 上报端点的成功路径", () => {
    it("TC-EVENT-HTTP-1 POST → 202，包络恒定 6 键（C-18）", async () => {
      harness = await build();

      const response = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .send({ event_type: "agent.online", payload: { reason: "boot" } });

      expect(response.status).toBe(202);
      expect(Object.keys(response.body).sort()).toEqual([
        "code",
        "data",
        "message",
        "request_id",
        "timestamp",
        "trace_id",
      ]);
    });

    it("TC-EVENT-HTTP-2 data 恒为 {event_id, event_type, accepted, occurred_at} 四项", async () => {
      harness = await build();

      const response = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .send({ event_type: "agent.online", payload: { reason: "boot" } });

      expect(response.status).toBe(202);
      expect(Object.keys(response.body.data).sort()).toEqual([
        "accepted",
        "event_id",
        "event_type",
        "occurred_at",
      ]);
      expect(response.body.data.event_type).toBe("agent.online");
      expect(response.body.data.accepted).toBe(true);
      expect(response.body.data.event_id).toBe(harness.repository.newEventId);
    });

    it("TC-EVENT-HTTP-3 幂等命中 → 202 + accepted=false + event_id 是既有那条", async () => {
      harness = await build();
      harness.repository.duplicate = true;

      const response = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .send({ event_type: "agent.online", payload: { reason: "boot" } });

      expect(response.status).toBe(202);
      expect(response.body.data.accepted).toBe(false);
      expect(response.body.data.event_id).toBe(harness.repository.existingEventId);
    });

    it("TC-EVENT-HTTP-4 上报端点是 **B 类路径**：路径里没有 project_id", async () => {
      harness = await build();

      const response = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .send({ event_type: "agent.online", payload: {} });

      expect(response.status).toBe(202);
      // B 类路径的 ctx.project_id 恒为空串（AI-24）。
      expect(harness.repository.appends[0]?.ctx.project_id).toBe("");
    });
  });

  describe("TC-EVENT-HTTP-5 上报端点的请求体校验", () => {
    beforeEach(async () => {
      harness = await build();
    });

    it("TC-EVENT-HTTP-5 未知顶层字段 → 400 + 10001 + details.field 指向它", async () => {
      const response = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .send({ event_type: "agent.online", payload: {}, extra: 1 });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("extra");
      expect(response.body.data).toBeNull();
      expect(harness.repository.appends).toHaveLength(0);
    });

    it("TC-EVENT-HTTP-6 缺 event_type → 400 + details.field=event_type", async () => {
      const response = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .send({ payload: {} });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("event_type");
      expect(harness.repository.appends).toHaveLength(0);
    });

    it("TC-EVENT-HTTP-7 event_type 不在闭集 → 400 + details.field=event_type", async () => {
      const response = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .send({ event_type: "agent.self_defined", payload: {} });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("event_type");
      expect(harness.repository.appends).toHaveLength(0);
    });

    it("TC-EVENT-HTTP-8 缺 payload → 400 + details.field=payload", async () => {
      const response = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .send({ event_type: "agent.online" });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("payload");
      expect(harness.repository.appends).toHaveLength(0);
    });

    it("TC-EVENT-HTTP-9 payload 是数组 → 400（载荷必须是 JSON 对象）", async () => {
      const response = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .send({ event_type: "agent.online", payload: [1, 2] });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("payload");
      expect(harness.repository.appends).toHaveLength(0);
    });

    it("TC-EVENT-HTTP-10 payload 是标量 → 400", async () => {
      const response = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .send({ event_type: "agent.online", payload: "not-an-object" });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("payload");
      expect(harness.repository.appends).toHaveLength(0);
    });

    it("TC-EVENT-HTTP-11 请求体不是对象 → 400 + details.field=body", async () => {
      // 数组：JSON 合法，但**不是对象**——这一条由控制器自己判。
      const response = await request(harness.app.getHttpServer()).post(AGENT_BASE).send([1, 2]);

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("body");
      expect(harness.repository.appends).toHaveLength(0);

      // 连 JSON 都不是的：请求体解析器先拒掉，同样是 400 + 10001。
      const malformed = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .set("Content-Type", "application/json")
        .send("{ 这不是 json");

      expect(malformed.status).toBe(400);
      expect(malformed.body.code).toBe(ERROR_CODES.INVALID_PARAM);
    });

    it("TC-EVENT-HTTP-12 occurred_at 不是 ISO-8601 → 400 + details.field=occurred_at", async () => {
      const response = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .send({ event_type: "agent.online", payload: {}, occurred_at: "昨天" });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("occurred_at");
      expect(harness.repository.appends).toHaveLength(0);
    });

    it("TC-EVENT-HTTP-13 occurred_at 合法 → 原样透传到事件", async () => {
      const response = await request(harness.app.getHttpServer()).post(AGENT_BASE).send({
        event_type: "agent.online",
        payload: {},
        occurred_at: "2026-12-27T03:21:44.000Z",
      });

      expect(response.status).toBe(202);
      expect(harness.repository.appends[0]?.write.occurred_at).toBe("2026-12-27T03:21:44.000Z");
    });
  });

  describe("TC-EVENT-HTTP-14 上报端点的授权", () => {
    it("TC-EVENT-HTTP-14 user 主体不能上报事件 → 401（凭据类型不适用于该接口）", async () => {
      harness = await build();
      currentPrincipal = principal();

      const response = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .send({ event_type: "agent.online", payload: {} });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
      expect(harness.repository.appends).toHaveLength(0);
    });

    it("TC-EVENT-HTTP-15 路径里的 agent_id 与 key 反查的不一致 → 403 + 40009", async () => {
      harness = await build();
      currentPrincipal = agentPrincipal("agt_2K8QF3M5T7X9B1C3D5F7H9J2M4");

      const response = await request(harness.app.getHttpServer())
        .post(AGENT_BASE)
        .send({ event_type: "agent.online", payload: {} });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.AGENT_KEY_MISMATCH);
      expect(harness.repository.appends).toHaveLength(0);
    });
  });

  describe("TC-EVENT-HTTP-16 项目事件流的帧格式", () => {
    beforeEach(async () => {
      currentPrincipal = principal();
      harness = await build();
      harness.repository.events = [
        storedEvent({
          event_id: "evt_1",
          event_type: "task.created",
          created_at: "2026-12-27T00:00:01.000Z",
          occurred_at: "2026-12-27T00:00:00.500Z",
          payload: { n: 1 },
        }),
      ];
    });

    it("TC-EVENT-HTTP-16 响应头是 text/event-stream，且关掉代理缓冲", async () => {
      const response = await request(harness.app.getHttpServer()).get(STREAM_BASE);

      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toContain("text/event-stream");
      expect(response.headers["cache-control"]).toContain("no-cache");
      // 不关掉缓冲的话事件会被攒着一起发，流就退化成同步响应了。
      expect(response.headers["x-accel-buffering"]).toBe("no");
    });

    it("TC-EVENT-HTTP-17 事件帧是 id: + data: + 空行，**没有** event: 字段", async () => {
      const response = await request(harness.app.getHttpServer()).get(STREAM_BASE);

      expect(response.text).toContain("id: evt_1\ndata: {");
      expect(response.text.endsWith("\n\n")).toBe(true);
      // 写了 `event:` 反而会让按**默认**事件名收帧的消费端丢弃这一帧。
      expect(response.text).not.toContain("event: ");
    });

    it("TC-EVENT-HTTP-18 data 里是**裸事件**（顶层字段），不是统一包络", async () => {
      const response = await request(harness.app.getHttpServer()).get(STREAM_BASE);

      const dataLine = response.text.split("\n").find((line) => line.startsWith("data:"));
      expect(dataLine).toBeDefined();
      const parsed = JSON.parse((dataLine ?? "").slice("data:".length)) as Record<string, unknown>;

      expect(parsed["event_id"]).toBe("evt_1");
      expect(parsed["event_type"]).toBe("task.created");
      expect(parsed["aggregate"]).toEqual({ type: "agent", id: FIXTURE.agent_id });
      // 包络字段**不出现**在 SSE 的 data 里。
      expect(parsed["code"]).toBeUndefined();
      expect(parsed["request_id"]).toBeUndefined();
      expect(parsed["data"]).toBeUndefined();
    });

    it("TC-EVENT-HTTP-19 空闲时的心跳是 `: ping` 注释帧（不产生事件）", async () => {
      harness.repository.events = [];
      harness.repository.cursor = null;
      const quiet = await build(["project_owner"], { keepAliveMs: 0, pollIntervalMs: 10 }, true);
      quiet.repository.events = [];

      const response = await request(quiet.app.getHttpServer()).get(STREAM_BASE);

      expect(response.text).toContain(": ping");
      expect(response.text).not.toContain("data:");
      await quiet.app.close();
    });
  });

  describe("TC-EVENT-HTTP-20 项目事件流的续传与过滤", () => {
    beforeEach(async () => {
      currentPrincipal = principal();
      harness = await build();
    });

    it("TC-EVENT-HTTP-20 Last-Event-ID 请求头透传给用例", async () => {
      harness.repository.cursor = {
        event_id: "evt_cursor",
        created_at: "2026-12-27T00:00:00.000Z",
      };

      await request(harness.app.getHttpServer())
        .get(STREAM_BASE)
        .set("Last-Event-ID", "evt_cursor");

      expect(harness.repository.cursorCalls[0]).toEqual({
        project_id: FIXTURE.project_id,
        event_id: "evt_cursor",
      });
    });

    it("TC-EVENT-HTTP-21 非法游标 → 400 + 10001 + details.field=Last-Event-ID", async () => {
      harness.repository.cursor = null;

      const response = await request(harness.app.getHttpServer())
        .get(STREAM_BASE)
        .set("Last-Event-ID", "evt_not_in_project");

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("Last-Event-ID");
      expect(response.body.data).toBeNull();
    });

    it("TC-EVENT-HTTP-22 event_types 过滤透传给仓储", async () => {
      await request(harness.app.getHttpServer()).get(`${STREAM_BASE}?event_types=task.created`);

      expect(harness.repository.listCalls[0]?.event_types).toEqual(["task.created"]);
    });

    it("TC-EVENT-HTTP-23 event_types 取值非法 → 400 + details.field=event_types", async () => {
      const response = await request(harness.app.getHttpServer()).get(
        `${STREAM_BASE}?event_types=alert.trigged`,
      );

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("event_types");
    });

    it("TC-EVENT-HTTP-24 未知查询参数 → 400 + 10001", async () => {
      const response = await request(harness.app.getHttpServer()).get(`${STREAM_BASE}?unknown=1`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
    });
  });

  describe("TC-EVENT-HTTP-25 项目事件流的授权与配额", () => {
    it("TC-EVENT-HTTP-25 invoker 角色没有 event:stream → 403 + 40004", async () => {
      currentPrincipal = principal();
      harness = await build(["invoker"]);

      const response = await request(harness.app.getHttpServer()).get(STREAM_BASE);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("event:stream");
    });

    it("TC-EVENT-HTTP-26 客户端断开 → 归还 D3 的并发额度", async () => {
      currentPrincipal = principal();
      harness = await build(
        ["project_owner"],
        { keepAliveMs: 50, pollIntervalMs: 20, maxDurationMs: 3000 },
        true,
      );

      await harness.app.listen(0);
      const address = harness.app.getHttpServer().address();
      if (address === null || typeof address === "string") {
        throw new Error("拿不到监听端口");
      }

      const client = httpRequest({
        host: "127.0.0.1",
        port: address.port,
        path: STREAM_BASE,
        method: "GET",
      });

      await new Promise<void>((resolve) => {
        client.on("response", (res) => {
          res.once("data", () => {
            // 收到第一个心跳帧就断开。
            client.destroy();
            resolve();
          });
        });
        client.on("error", () => {
          resolve();
        });
        client.end();
      });

      // 断开事件是异步到达的——轮询等待额度归还，最多等 5 s。
      const deadline = Date.now() + 5_000;
      const scope = `tenant:${FIXTURE.tenant_id}:project:${FIXTURE.project_id}:stream_connections`;
      while (Date.now() < deadline) {
        if ((harness.counters.gauges.get(scope) ?? 0) === 0) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(harness.counters.gauges.get(scope)).toBe(0);
    });
  });
});

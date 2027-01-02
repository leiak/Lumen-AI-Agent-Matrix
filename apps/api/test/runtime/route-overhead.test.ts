/**
 * **平台路由开销**（M2-2 / C-152 / OI-11）的**载体**测试。
 *
 * 覆盖的契约：
 *   - `docs/roadmap/milestones.md` §3.2 的 **M2-2**：平台路由开销 p99 < 50ms，
 *     口径是「**网关入站到转发出去的差值**」；
 *   - `docs/conflict-ledger.md` **C-152**：载体是响应头
 *     `X-Platform-Route-Overhead-Ms`，**仅**同步调用端点回带，**缺省即未测量**；
 *   - `docs/open-issues.md` **OI-11**（已裁决）：候选 A 的落地细则；
 *   - `docs/contracts/api-index.md` §8.2（响应头清单）。
 *
 * 用例编号：TC-ROUTE-OVH-4 ~ TC-ROUTE-OVH-12。
 *
 * ## 这一层盯的是「载体」，不是「口径」
 *
 * 口径（差值算得对不对）在 `packages/agent-runtime/test/route-overhead.test.ts`。
 * 这一层盯的是**测量值怎么从平台内部走到压测脚本手里**：
 *
 *   ① 入站时刻在**中间件**取（请求进网关的第一站）；
 *   ② 它经 Guard → 授权层**透传**进 `RequestContext`，中间不能丢；
 *   ③ 接口层把它写进响应头 `X-Platform-Route-Overhead-Ms`；
 *   ④ **只在测得出的时候**写：异步受理、幂等重放、流式端点一律**不带**这个头。
 *
 * 第 ④ 条是最容易出错的一条：把"没测"写成 `0`，M2-2 的 p99 就凭空多出一批 0，
 * 数字反而更好看——指标看上去达标了，实际上一条都没测过。
 */

import { type ExecutionContext, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import { AgentInvocationService } from "@agentvisor/agent-runtime";
import {
  FakeCallRecordRepository,
  FakeInvocationCounter,
  FakeInvocationTargetRepository,
  FakeOutboundAgentClient,
  FakeOutboundCredentialResolver,
  invocationRoute,
} from "@agentvisor/agent-runtime/testing";
import { FakeTaskDispatcher, FakeTaskRepository } from "@agentvisor/task-runtime/testing";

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
import { buildRequestMeta, type RequestMeta } from "../../src/interface/http/request-meta";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { InvokeController } from "../../src/interface/runtime/invoke.controller";
import {
  FIXTURE,
  FakeAuditSink,
  FakeAuthorizationRepository,
  FakeIdempotencyStore,
  principal,
  requestContext,
} from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/agents/${FIXTURE.agent_id}`;

/** 响应头的名字（C-152 的载体）。 */
const OVERHEAD_HEADER = "x-platform-route-overhead-ms";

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
  readonly events: StreamMessage[] = [
    { event: "start", data: { trace_id: "tr_x", span_id: "sp_x", capability: "review" } },
    { event: "end", data: { trace_id: "tr_x", span_id: "sp_x", finish_reason: "stop" } },
  ];

  async execute(command: {
    agent_id: string;
    capability: string;
  }): Promise<StreamInvocationOutcome> {
    void command;
    const events = this.events;
    return {
      call_id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      messages: {
        async *[Symbol.asyncIterator]() {
          for (const event of events) {
            yield event;
          }
        },
      },
      cancel: async (): Promise<boolean> => true,
    };
  }
}

describe("TC-ROUTE-OVH-4 入站打点", () => {
  it("buildRequestMeta 的 received_at_ms 就是注入的时钟", () => {
    const meta = buildRequestMeta({}, () => 1_700_000_000_000);
    expect(meta.received_at_ms).toBe(1_700_000_000_000);
  });

  it("缺省时钟也给得出一个有限的入站时刻", () => {
    const meta = buildRequestMeta({});
    expect(Number.isFinite(meta.received_at_ms)).toBe(true);
    expect(meta.received_at_ms).toBeGreaterThan(0);
  });
});

describe("TC-ROUTE-OVH-5 中间件挂载入站时刻", () => {
  it("RequestMetaMiddleware 把 received_at_ms 挂到 req.requestMeta", () => {
    const middleware = new RequestMetaMiddleware();
    const req: { headers: Record<string, string>; requestMeta?: RequestMeta } = { headers: {} };
    const res = {
      status: () => res,
      setHeader: (): void => undefined,
    };
    let called = false;
    middleware.use(req, res, () => {
      called = true;
    });
    expect(called).toBe(true);
    const meta = req.requestMeta as { received_at_ms?: number } | undefined;
    expect(typeof meta?.received_at_ms).toBe("number");
  });
});

describe("TC-ROUTE-OVH-6 / TC-ROUTE-OVH-7 入站时刻的透传", () => {
  /** 造一个只暴露 `getHandler` 与 `switchToHttp` 的 `ExecutionContext` 假实现。 */
  function executionContext(handler: unknown, req: unknown): ExecutionContext {
    return {
      getHandler: () => handler,
      getClass: () => class {},
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => ({}),
      }),
    } as unknown as ExecutionContext;
  }

  it("AuthGuard 把 requestMeta.received_at_ms 装配进 ctx", async () => {
    const resolver = { resolve: async () => principal() };
    const authorization = new AuthorizationService(new FakeAuthorizationRepository());
    const guard = new AuthGuard(resolver, authorization, new FakeAuditSink());

    const req: {
      headers: Record<string, string | string[] | undefined>;
      params?: Record<string, string | undefined>;
      requestMeta?: { trace_id: string; request_id: string; received_at_ms: number };
      auth?: unknown;
    } = {
      headers: {},
      params: { project_id: "prj_x" },
      requestMeta: { trace_id: "tr_1", request_id: "req_1", received_at_ms: 1_700_000_000_000 },
    };

    await expect(guard.canActivate(executionContext(() => undefined, req))).resolves.toBe(true);
    const auth = req.auth as { ctx: { received_at_ms?: number } };
    expect(auth.ctx.received_at_ms).toBe(1_700_000_000_000);
  });

  it("AuthorizationService.authorizeTenant 同样把它写进 ctx（租户作用域端点）", async () => {
    const authorization = new AuthorizationService(new FakeAuthorizationRepository());
    const authorized = await authorization.authorizeTenant(principal(), {
      trace_id: "tr_1",
      request_id: "req_1",
      received_at_ms: 1_700_000_000_123,
    });
    expect(authorized.ctx.received_at_ms).toBe(1_700_000_000_123);
  });
});

describe("TC-ROUTE-OVH-8 ~ TC-ROUTE-OVH-12 响应头载体", () => {
  let app: INestApplication;
  let invokeUseCase: StubInvokeUseCase;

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
        { provide: StreamInvokeAgentUseCase, useValue: new StubStreamUseCase() },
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
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-ROUTE-OVH-8 同步调用回带测量值", () => {
    it("200 响应带 X-Platform-Route-Overhead-Ms，值与用例返回值一致", async () => {
      invokeUseCase.result = { kind: "sync", data: { ok: true }, route_overhead_ms: 42 };

      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(200);
      expect(response.headers[OVERHEAD_HEADER]).toBe("42");
      expect(response.body.code).toBe(ERROR_CODES.OK);
    });
  });

  describe("TC-ROUTE-OVH-9 异步受理不带", () => {
    it("options.async=true → 受理响应里没有这个头（请求内还没转发）", async () => {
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
      expect(response.headers[OVERHEAD_HEADER]).toBeUndefined();
    });
  });

  describe("TC-ROUTE-OVH-10 未测量 ≠ 0", () => {
    it("用例没给出测量值 → **不带**这个头（不是 0）", async () => {
      invokeUseCase.result = { kind: "sync", data: { ok: true } };

      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(200);
      expect(response.headers[OVERHEAD_HEADER]).toBeUndefined();
    });
  });

  describe("TC-ROUTE-OVH-12 流式端点不带", () => {
    it("流式调用的响应里没有这个头（响应头在转发前就发出去了）", async () => {
      const response = await request(app.getHttpServer())
        .post(`${BASE}/invoke/stream`)
        .send({ capability: "review", input: {} });

      expect(response.status).toBe(200);
      expect(response.headers[OVERHEAD_HEADER]).toBeUndefined();
    });
  });
});

describe("TC-ROUTE-OVH-11 幂等快照不含测量值", () => {
  const ROUTE = invocationRoute();

  /** 组一个真实用例（替身只换仓储与出向客户端）。 */
  function harness(now: () => number): {
    readonly useCase: InvokeAgentUseCase;
    readonly idempotency: FakeIdempotencyStore;
  } {
    const targets = new FakeInvocationTargetRepository();
    targets.candidates = { capable: [ROUTE], enabled_count: 1, disabled_count: 0 };
    targets.capabilities.set(
      ROUTE.version_id,
      new Map([
        [
          "review",
          {
            name: "review",
            input_schema: { type: "object" },
            output_schema: { type: "object" },
            supports_stream: false,
            supports_async: false,
            dangerous: false,
          },
        ],
      ]),
    );

    const idempotency = new FakeIdempotencyStore();
    const invocation = new AgentInvocationService(
      targets,
      new FakeOutboundCredentialResolver(),
      new FakeOutboundAgentClient(),
      new FakeCallRecordRepository(),
      undefined,
      now,
    );
    const useCase = new InvokeAgentUseCase(
      invocation,
      new FakeInvocationCounter(),
      new FakeTaskRepository(),
      new FakeTaskDispatcher(),
      idempotency,
      {
        projectQps: 100,
        agentQps: 10,
        maxInflightStreams: 50,
        maxInflightTasks: 1000,
        maxPayloadBytes: 1_048_576,
        rateWindowSeconds: 60,
      },
    );
    return { useCase, idempotency };
  }

  it("首次调用量出路由开销，但**快照里只有业务结果**", async () => {
    const { useCase, idempotency } = harness(() => 1_700_000_050);
    const ctx = { ...requestContext(), received_at_ms: 1_700_000_000 };

    const first = await useCase.execute(
      {
        agent_id: ROUTE.agent_id,
        capability: "review",
        input: {},
        idempotency_key: "review-2026-12-31-0001",
      },
      ctx,
    );
    expect(first.kind).toBe("sync");
    if (first.kind !== "sync") {
      return;
    }
    expect(first.route_overhead_ms).toBe(50);

    const record = [...idempotency.saved.values()][0];
    expect(record).toBeDefined();
    expect(record?.response_data).not.toHaveProperty("route_overhead_ms");
    expect(record?.response_data).toEqual({ kind: "sync", data: { ok: true } });
  });

  it("重放**不返回**测量值——重放没有发生转发", async () => {
    const { useCase } = harness(() => 1_700_000_050);
    const ctx = { ...requestContext(), received_at_ms: 1_700_000_000 };
    const command = {
      agent_id: ROUTE.agent_id,
      capability: "review",
      input: {},
      idempotency_key: "review-2026-12-31-0002",
    };

    await useCase.execute(command, ctx);
    const replay = await useCase.execute(command, ctx);

    expect(replay.kind).toBe("sync");
    if (replay.kind !== "sync") {
      return;
    }
    expect(replay.route_overhead_ms).toBeUndefined();
    expect(replay.data).toEqual({ ok: true });
  });
});

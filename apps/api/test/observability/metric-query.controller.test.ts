/**
 * 智能体指标端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `getAgentMetrics`：`GET /v1/projects/{project_id}/agents/{agent_id}/metrics`，
 *     查询参数 `metric`（闭集 8 个）/ `range_start` / `range_end` / `step_sec`；
 *   - CT-31：入参校验发生在 **Controller 层**（非法枚举 / 缺参数 / 越界步长 /
 *     未知参数 → `10001` + `details.field`，用例**不被调用**）；
 *   - api-index §8 矩阵第 42 行：`getAgentMetrics` → `agent:metric_read`；
 *   - C-18（包络字段集恒定 6 项）；
 *   - O-25（只接受目录内指标名）：闭集外的指标名在 Controller 层就被拒。
 *
 * ## 为什么"闭集"要在**两层**各拒一次
 *
 * Controller 层拒的是"调用方写了什么"（`metric=agent_call_total_v2` 这种
 * 近似名），用例层拒的是"值本身是否合法"。少任何一层，契约就会从某一侧漏出去：
 * 只在用例层拒，错误码从 Controller 之外抛出来，HTTP 表面不是 `400`；
 * 只在 Controller 层拒，用例被别的调用方复用时就失去防线。
 *
 * 用例编号：TC-METRIC-HTTP-1 ~ TC-METRIC-HTTP-12。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "@agentvisor/protocol";
import type { RequestContext, Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type { AuthorizationRepository } from "../../src/application/authorization/authorization.repository";
import {
  GetAgentMetricsUseCase,
  type MetricQueryCommand,
  type MetricQueryResult,
} from "../../src/application/observability/metric-query.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { AgentMetricController } from "../../src/metric-query/metric-query.controller";
import { FIXTURE, FakeAuditSink, principal } from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/agents/${FIXTURE.agent_id}/metrics`;

/** 指标查询用例的假实现。 */
class StubGetAgentMetricsUseCase {
  readonly calls: MetricQueryCommand[] = [];
  readonly ctxs: RequestContext[] = [];
  result: MetricQueryResult | Error = {
    metric: "agent_call_total",
    series: [
      {
        metric: "agent_call_total",
        labels: { tenant_id: FIXTURE.tenant_id, agent_id: FIXTURE.agent_id },
        points: [{ ts: "2026-12-20T08:00:00.000Z", value: 3 }],
      },
    ],
    step_sec: 60,
    range_start: "2026-12-20T08:00:00.000Z",
    range_end: "2026-12-20T09:00:00.000Z",
  };

  async execute(command: MetricQueryCommand, ctx: RequestContext): Promise<MetricQueryResult> {
    this.calls.push(command);
    this.ctxs.push(ctx);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 记录鉴权时看到的 `project_id` 的授权仓储。 */
class RecordingAuthorizationRepository implements AuthorizationRepository {
  readonly seenProjectIds: string[] = [];

  constructor(private readonly roles: readonly Role[]) {}

  async findProjectRoles(ctx: RequestContext, userId: string): Promise<readonly Role[]> {
    void userId;
    this.seenProjectIds.push(ctx.project_id);
    return this.roles;
  }

  async findTenantRoles(ctx: RequestContext, userId: string): Promise<readonly Role[]> {
    void ctx;
    void userId;
    return this.roles;
  }

  async findProjectTenant(ctx: RequestContext, projectId: string): Promise<string | null> {
    void ctx;
    void projectId;
    return FIXTURE.tenant_id;
  }
}

describe("智能体指标端点", () => {
  let app: INestApplication;
  let useCase: StubGetAgentMetricsUseCase;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const authRepo = new RecordingAuthorizationRepository(roles);
    const moduleRef = await Test.createTestingModule({
      controllers: [AgentMetricController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        { provide: AuthorizationService, useValue: new AuthorizationService(authRepo) },
        { provide: GetAgentMetricsUseCase, useValue: useCase },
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
    useCase = new StubGetAgentMetricsUseCase();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-METRIC-HTTP-1 正常路径", () => {
    it("GET .../metrics → 200，包络恒定 6 字段", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_call_total",
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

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

    it("data 是 openapi MetricsResponse 形状（series / step_sec / range_start / range_end）", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_call_total",
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(response.body.data).toMatchObject({
        step_sec: 60,
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });
      expect(response.body.data.series).toHaveLength(1);
      expect(response.body.data.series[0].metric).toBe("agent_call_total");
      expect(response.body.data.series[0].points[0]).toEqual({
        ts: "2026-12-20T08:00:00.000Z",
        value: 3,
      });
    });

    it("路径里的 agent_id 与查询参数一起透传给用例", async () => {
      await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_qps",
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(useCase.calls[0]?.agent_id).toBe(FIXTURE.agent_id);
      expect(useCase.calls[0]?.metric).toBe("agent_qps");
    });

    it("租户与项目边界来自 ctx，不是入参", async () => {
      await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_qps",
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(useCase.ctxs[0]?.tenant_id).toBe(FIXTURE.tenant_id);
      expect(useCase.ctxs[0]?.project_id).toBe(FIXTURE.project_id);
    });

    it("step_sec 缺省为 60，显式传值时透传", async () => {
      await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_qps",
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });
      expect(useCase.calls[0]?.step_sec).toBe(60);

      await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_qps",
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        step_sec: "300",
      });
      expect(useCase.calls[1]?.step_sec).toBe(300);
    });
  });

  describe("TC-METRIC-HTTP-2 入参校验（CT-31）", () => {
    it("缺 metric → 10001 + details.field=metric，用例不被调用", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("metric");
      expect(useCase.calls).toHaveLength(0);
    });

    it("metric 不在目录闭集内 → 10001（近似名也不放行）", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_call_total_v2",
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("metric");
      expect(useCase.calls).toHaveLength(0);
    });

    it("缺 range_start → 10001 + details.field=range_start", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_qps",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("range_start");
      expect(useCase.calls).toHaveLength(0);
    });

    it("缺 range_end → 10001 + details.field=range_end", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_qps",
        range_start: "2026-12-20T08:00:00.000Z",
      });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("range_end");
      expect(useCase.calls).toHaveLength(0);
    });

    it("时间戳非法 → 10001 + details.field=range_start", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_qps",
        range_start: "not-a-date",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("range_start");
      expect(useCase.calls).toHaveLength(0);
    });

    it("step_sec 小于 10 → 10001 + details.field=step_sec", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_qps",
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        step_sec: "5",
      });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("step_sec");
      expect(useCase.calls).toHaveLength(0);
    });

    it("step_sec 不是整数 → 10001", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_qps",
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        step_sec: "60.5",
      });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("step_sec");
      expect(useCase.calls).toHaveLength(0);
    });

    it("未知查询参数 → 10001（不静默忽略）", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_qps",
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        labels: "all",
      });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("labels");
      expect(useCase.calls).toHaveLength(0);
    });

    it("调用方传 tenant_id → 10001（租户过滤只能由服务端注入）", async () => {
      const response = await request(app.getHttpServer()).get(BASE).query({
        metric: "agent_qps",
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        tenant_id: FIXTURE.other_tenant_id,
      });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("tenant_id");
      expect(useCase.calls).toHaveLength(0);
    });
  });

  describe("TC-METRIC-HTTP-3 权限", () => {
    it("没有 agent:metric_read 权限 → 403 + 40004", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).get(BASE).query({
        metric: "agent_qps",
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("agent:metric_read");

      await viewerApp.close();
    });
  });
});

/**
 * 告警端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `listAlertRules` / `createAlertRule` / `updateAlertRule` / `deleteAlertRule`
 *     / `listAlerts` / `ackAlert`；
 *   - C-18：包络字段集恒定 6 项；
 *   - CT-31：入参校验在 Controller 层，非法枚举 / 越界分页 / 未知字段 → `10001`
 *     + `details.field`，**用例不被调用**；
 *   - R-07：`expr` 不在 `AlertRuleUpsert` 里——传入即拒；
 *   - R-30：权限点 `alert_rule:read` / `alert_rule:write` / `alert_rule:delete`
 *     / `alert:read` / `alert:ack`；
 *   - AI-02 / R-25：ack 是 C 类路径，服务端**反查**归属项目后再鉴权。
 *
 * 用例编号：TC-ALERT-HTTP-1 ~ TC-ALERT-HTTP-23。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type {
  AlertRuleInput,
  AlertRuleView,
  ListAlertRulesResult,
} from "../../src/application/alerting/alert-rule.usecase";
import {
  CreateAlertRuleUseCase,
  DeleteAlertRuleUseCase,
  ListAlertRulesUseCase,
  UpdateAlertRuleUseCase,
} from "../../src/application/alerting/alert-rule.usecase";
import type { AlertView, ListAlertsResult } from "../../src/application/alerting/alert.usecase";
import { AckAlertUseCase, ListAlertsUseCase } from "../../src/application/alerting/alert.usecase";
import {
  AlertAckController,
  AlertListController,
} from "../../src/interface/alerting/alert.controller";
import { AlertRuleController } from "../../src/interface/alerting/alert-rule.controller";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { ProjectScopeResolverRegistry } from "../../src/interface/http/project-scope";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { FIXTURE, FakeAuditSink, FakeAuthorizationRepository, principal } from "../support/fakes";

const RULES_BASE = `/v1/projects/${FIXTURE.project_id}/alert-rules`;
const ALERTS_BASE = `/v1/projects/${FIXTURE.project_id}/alerts`;
const RULE_ID = "alr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const ALERT_ID = "alt_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 一条规则视图。 */
function ruleView(overrides: Partial<AlertRuleView> = {}): AlertRuleView {
  return {
    id: RULE_ID,
    name: "高错误率",
    target_type: "project",
    metric: "error_rate",
    operator: "gt",
    threshold: 0.05,
    window_sec: 300,
    severity: "warning",
    channels: ["console"],
    expr: "sum(rate(...))",
    enabled: true,
    created_at: "2026-12-19T08:00:00.000Z",
    ...overrides,
  };
}

/** 一条告警视图。 */
function alertView(overrides: Partial<AlertView> = {}): AlertView {
  return {
    id: ALERT_ID,
    rule_id: RULE_ID,
    target_type: "project",
    severity: "warning",
    status: "firing",
    message: "错误率 0.09 超过阈值 0.05",
    metric_value: 0.09,
    started_at: "2026-12-19T08:00:00.000Z",
    ...overrides,
  };
}

/** 规则列表用例的假实现。 */
class StubListRulesUseCase {
  readonly calls: { page: number; page_size: number }[] = [];
  result: ListAlertRulesResult | Error = {
    items: [ruleView()],
    page: 1,
    page_size: 20,
    total: 1,
    has_next: false,
  };

  async execute(command: { page: number; page_size: number }): Promise<ListAlertRulesResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 创建 / 更新规则用例的假实现。 */
class StubWriteRuleUseCase {
  readonly calls: (AlertRuleInput & { rule_id?: string })[] = [];
  result: AlertRuleView | Error = ruleView();

  async execute(command: AlertRuleInput & { rule_id?: string }): Promise<AlertRuleView> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 删除规则用例的假实现。 */
class StubDeleteRuleUseCase {
  readonly calls: { rule_id: string }[] = [];
  result: { rule_id: string; cascade: number } | Error = { rule_id: RULE_ID, cascade: 3 };

  async execute(command: { rule_id: string }): Promise<{ rule_id: string; cascade: number }> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 告警列表用例的假实现。 */
class StubListAlertsUseCase {
  readonly calls: unknown[] = [];
  result: ListAlertsResult | Error = {
    items: [alertView()],
    page: 1,
    page_size: 20,
    total: 1,
    has_next: false,
  };

  async execute(command: unknown): Promise<ListAlertsResult> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** ack 用例的假实现。 */
class StubAckUseCase {
  readonly calls: { alert_id: string }[] = [];
  result: AlertView | Error = alertView({ status: "acked" });

  async execute(command: { alert_id: string }): Promise<AlertView> {
    this.calls.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

describe("告警端点", () => {
  let app: INestApplication;
  let listRules: StubListRulesUseCase;
  let createRule: StubWriteRuleUseCase;
  let updateRule: StubWriteRuleUseCase;
  let deleteRule: StubDeleteRuleUseCase;
  let listAlerts: StubListAlertsUseCase;
  let ackAlert: StubAckUseCase;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const registry = new ProjectScopeResolverRegistry();
    registry.register("alert", {
      resolve: async (): Promise<string> => FIXTURE.project_id,
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [AlertRuleController, AlertListController, AlertAckController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: ProjectScopeResolverRegistry, useValue: registry },
        { provide: ListAlertRulesUseCase, useValue: listRules },
        { provide: CreateAlertRuleUseCase, useValue: createRule },
        { provide: UpdateAlertRuleUseCase, useValue: updateRule },
        { provide: DeleteAlertRuleUseCase, useValue: deleteRule },
        { provide: ListAlertsUseCase, useValue: listAlerts },
        { provide: AckAlertUseCase, useValue: ackAlert },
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
    listRules = new StubListRulesUseCase();
    createRule = new StubWriteRuleUseCase();
    updateRule = new StubWriteRuleUseCase();
    deleteRule = new StubDeleteRuleUseCase();
    listAlerts = new StubListAlertsUseCase();
    ackAlert = new StubAckUseCase();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-ALERT-HTTP-1 规则列表", () => {
    it("GET .../alert-rules → 200，包络 6 键", async () => {
      const response = await request(app.getHttpServer()).get(RULES_BASE);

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
      expect(response.body.data.items[0].id).toBe(RULE_ID);
    });

    it("分页默认值是 page=1 / page_size=20（C-17）", async () => {
      await request(app.getHttpServer()).get(RULES_BASE);

      expect(listRules.calls[0]).toEqual({ page: 1, page_size: 20 });
    });

    it("未知查询参数 → 400 + 10001，且用例不被调用", async () => {
      const response = await request(app.getHttpServer()).get(`${RULES_BASE}?unknown=1`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("unknown");
      expect(listRules.calls).toHaveLength(0);
    });

    it("page_size 超上限（> 200）→ 400 + 10001", async () => {
      const response = await request(app.getHttpServer()).get(`${RULES_BASE}?page_size=500`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("page_size");
      expect(listRules.calls).toHaveLength(0);
    });
  });

  describe("TC-ALERT-HTTP-2 创建规则", () => {
    const validBody = {
      name: "高错误率",
      target_type: "project",
      metric: "error_rate",
      operator: "gt",
      threshold: 0.05,
      window_sec: 300,
      severity: "warning",
    };

    it("POST .../alert-rules → 201", async () => {
      const response = await request(app.getHttpServer()).post(RULES_BASE).send(validBody);

      expect(response.status).toBe(201);
      expect(response.body.data.id).toBe(RULE_ID);
      expect(createRule.calls).toHaveLength(1);
    });

    it("请求体里的 `expr` 被拒（R-07：表达式由平台预置）", async () => {
      const response = await request(app.getHttpServer())
        .post(RULES_BASE)
        .send({ ...validBody, expr: 'up{job="x"}' });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("expr");
      expect(createRule.calls).toHaveLength(0);
    });

    it("未知请求体字段 → 400 + 10001", async () => {
      const response = await request(app.getHttpServer())
        .post(RULES_BASE)
        .send({ ...validBody, foo: "bar" });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("foo");
      expect(createRule.calls).toHaveLength(0);
    });

    it("缺必填字段 → 400 + 10001 + details.field", async () => {
      const { severity: _severity, ...withoutSeverity } = validBody;
      const response = await request(app.getHttpServer()).post(RULES_BASE).send(withoutSeverity);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("severity");
      expect(createRule.calls).toHaveLength(0);
    });

    it("非法枚举值 → 400 + 10001 + details.field", async () => {
      const response = await request(app.getHttpServer())
        .post(RULES_BASE)
        .send({ ...validBody, metric: "cpu_usage" });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("metric");
      expect(createRule.calls).toHaveLength(0);
    });

    it("非数字的 `threshold` → 400 + 10001", async () => {
      const response = await request(app.getHttpServer())
        .post(RULES_BASE)
        .send({ ...validBody, threshold: "0.05" });

      expect(response.status).toBe(400);
      expect(response.body.details.field).toBe("threshold");
      expect(createRule.calls).toHaveLength(0);
    });
  });

  describe("TC-ALERT-HTTP-3 更新与删除规则", () => {
    const validBody = {
      name: "高错误率",
      target_type: "project",
      metric: "error_rate",
      operator: "gt",
      threshold: 0.05,
      window_sec: 300,
      severity: "warning",
    };

    it("PATCH .../alert-rules/{rule_id} → 200，rule_id 透传给用例", async () => {
      const response = await request(app.getHttpServer())
        .patch(`${RULES_BASE}/${RULE_ID}`)
        .send(validBody);

      expect(response.status).toBe(200);
      expect(updateRule.calls[0]?.rule_id).toBe(RULE_ID);
    });

    it("DELETE .../alert-rules/{rule_id} → 200，带级联计数", async () => {
      const response = await request(app.getHttpServer()).delete(`${RULES_BASE}/${RULE_ID}`);

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({ rule_id: RULE_ID, cascade: 3 });
      expect(deleteRule.calls[0]?.rule_id).toBe(RULE_ID);
    });

    it("规则不存在 → 404 + 10004", async () => {
      deleteRule.result = new PlatformError(ERROR_CODES.NOT_FOUND, "告警规则不存在");

      const response = await request(app.getHttpServer()).delete(`${RULES_BASE}/${RULE_ID}`);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.NOT_FOUND);
      expect(response.body.data).toBeNull();
    });
  });

  describe("TC-ALERT-HTTP-4 告警实例列表", () => {
    it("GET .../alerts → 200", async () => {
      const response = await request(app.getHttpServer()).get(ALERTS_BASE);

      expect(response.status).toBe(200);
      expect(response.body.data.items).toHaveLength(1);
      expect(response.body.data.items[0].id).toBe(ALERT_ID);
    });

    it("过滤参数透传给用例", async () => {
      await request(app.getHttpServer()).get(`${ALERTS_BASE}?status=firing&severity=critical`);

      expect(listAlerts.calls[0]).toMatchObject({
        filters: { status: "firing", severity: "critical" },
      });
    });

    it("非法 `status` 枚举 → 400 + 10001，且用例不被调用", async () => {
      const response = await request(app.getHttpServer()).get(`${ALERTS_BASE}?status=unknown`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details.field).toBe("status");
      expect(listAlerts.calls).toHaveLength(0);
    });
  });

  describe("TC-ALERT-HTTP-5 确认告警", () => {
    it("POST /v1/alerts/{alert_id}/ack → 200", async () => {
      const response = await request(app.getHttpServer()).post(`/v1/alerts/${ALERT_ID}/ack`);

      expect(response.status).toBe(200);
      expect(response.body.data.status).toBe("acked");
      expect(ackAlert.calls[0]?.alert_id).toBe(ALERT_ID);
    });

    it("对已终结的告警确认 → 409 + 10005 CONFLICT", async () => {
      ackAlert.result = new PlatformError(ERROR_CODES.CONFLICT, "告警已终结，不能确认");

      const response = await request(app.getHttpServer()).post(`/v1/alerts/${ALERT_ID}/ack`);

      expect(response.status).toBe(409);
      expect(response.body.code).toBe(ERROR_CODES.CONFLICT);
    });

    it("告警不存在 → 404 + 10004", async () => {
      ackAlert.result = new PlatformError(ERROR_CODES.NOT_FOUND, "告警不存在");

      const response = await request(app.getHttpServer()).post(`/v1/alerts/${ALERT_ID}/ack`);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.NOT_FOUND);
    });
  });

  describe("TC-ALERT-HTTP-6 授权", () => {
    it("viewer 角色 → 规则写操作 403（`alert_rule:write`）", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).post(RULES_BASE).send({
        name: "高错误率",
        target_type: "project",
        metric: "error_rate",
        operator: "gt",
        threshold: 0.05,
        window_sec: 300,
        severity: "warning",
      });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("alert_rule:write");
      expect(createRule.calls).toHaveLength(0);

      await viewerApp.close();
    });

    it("viewer 角色 → ack 403（`alert:ack`）", async () => {
      const viewerApp = await build(["viewer"]);

      const response = await request(viewerApp.getHttpServer()).post(`/v1/alerts/${ALERT_ID}/ack`);

      expect(response.status).toBe(403);
      expect(response.body.details.required_action).toBe("alert:ack");
      expect(ackAlert.calls).toHaveLength(0);

      await viewerApp.close();
    });

    it("operator 角色 → 删除规则 403（`alert_rule:delete` 不授予 operator）", async () => {
      const operatorApp = await build(["operator"]);

      const response = await request(operatorApp.getHttpServer()).delete(
        `${RULES_BASE}/${RULE_ID}`,
      );

      expect(response.status).toBe(403);
      expect(response.body.details.required_action).toBe("alert_rule:delete");
      expect(deleteRule.calls).toHaveLength(0);

      await operatorApp.close();
    });

    it("operator 角色 → 列表与 ack 放行", async () => {
      const operatorApp = await build(["operator"]);

      const listResponse = await request(operatorApp.getHttpServer()).get(ALERTS_BASE);
      const ackResponse = await request(operatorApp.getHttpServer()).post(
        `/v1/alerts/${ALERT_ID}/ack`,
      );

      expect(listResponse.status).toBe(200);
      expect(ackResponse.status).toBe(200);

      await operatorApp.close();
    });
  });
});

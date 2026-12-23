/**
 * 告警规则用例测试。
 *
 * 覆盖的契约：
 *   - `docs/platform/alert-rules.md` R-01（`alr_` 前缀）、R-04 / R-05（目标耦合与前缀）、
 *     R-06 / R-07（`expr` 平台预置、用户不可自定义）、R-08（窗口落库时展开）、
 *     R-11（阈值量纲）、R-12（能力名闭集）、R-21（禁用不评估）、R-32（渠道数组）；
 *   - `docs/platform/audit-events.md` §5 / §6（`alert_rule.create` / `update` / `delete`
 *     的动作名与 detail 键集合）；
 *   - C-10（租户边界只来自 `ctx`）、CT-31（入参非法一律 `10001`）。
 *
 * 用例编号：TC-ALERTRULE-1 ~ TC-ALERTRULE-20。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AlertRuleEntry,
  AlertRulePage,
  AlertRuleRepository,
  AlertTargetResolver,
} from "../../src/application/alerting/alert-rule.repository";
import {
  CreateAlertRuleUseCase,
  DeleteAlertRuleUseCase,
  ListAlertRulesUseCase,
  UpdateAlertRuleUseCase,
  type AlertRuleInput,
} from "../../src/application/alerting/alert-rule.usecase";
import type { AuditEvent, AuditSink } from "../../src/application/audit/audit-sink";
import { buildAlertExpr } from "../../src/domain/alerting/alert-metric";
import { FIXTURE, requestContext } from "../support/fakes";

const RULE_ID = "alr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 造一条规则。 */
function ruleEntry(overrides: Partial<AlertRuleEntry> = {}): AlertRuleEntry {
  return {
    id: RULE_ID,
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    name: "高错误率",
    target_type: "project",
    target_id: undefined,
    metric: "error_rate",
    operator: "gt",
    threshold: 0.05,
    window_sec: 300,
    severity: "warning",
    channels: ["console"],
    expr: buildAlertExpr("error_rate", 300),
    enabled: true,
    created_by: FIXTURE.subject,
    created_at: "2026-12-19T08:00:00.000Z",
    updated_at: "2026-12-19T08:00:00.000Z",
    ...overrides,
  };
}

/** 规则输入。 */
function ruleInput(overrides: Partial<AlertRuleInput> = {}): AlertRuleInput {
  return {
    name: "高错误率",
    target_type: "project",
    metric: "error_rate",
    operator: "gt",
    threshold: 0.05,
    window_sec: 300,
    severity: "warning",
    ...overrides,
  };
}

/** 规则仓储的假实现。 */
class StubAlertRuleRepository implements AlertRuleRepository {
  readonly inserted: AlertRuleEntry[] = [];
  readonly updated: { ruleId: string; entry: AlertRuleEntry }[] = [];
  readonly deleted: string[] = [];
  alertCount = 0;

  constructor(
    private readonly page: AlertRulePage = { items: [ruleEntry()], total: 1 },
    private readonly existing: AlertRuleEntry | null = ruleEntry(),
  ) {}

  async list(ctx: RequestContext, page: number, pageSize: number): Promise<AlertRulePage> {
    void ctx;
    void page;
    void pageSize;
    return this.page;
  }

  async find(ctx: RequestContext, ruleId: string): Promise<AlertRuleEntry | null> {
    void ctx;
    return this.existing?.id === ruleId ? this.existing : null;
  }

  async insert(ctx: RequestContext, entry: AlertRuleEntry): Promise<void> {
    void ctx;
    this.inserted.push(entry);
  }

  async update(
    ctx: RequestContext,
    ruleId: string,
    entry: AlertRuleEntry,
  ): Promise<AlertRuleEntry | null> {
    void ctx;
    if (this.existing?.id !== ruleId) {
      return null;
    }
    this.updated.push({ ruleId, entry });
    return entry;
  }

  async delete(ctx: RequestContext, ruleId: string): Promise<string | null> {
    void ctx;
    if (this.existing?.id !== ruleId) {
      return null;
    }
    this.deleted.push(ruleId);
    return ruleId;
  }

  async countAlerts(ctx: RequestContext, ruleId: string): Promise<number> {
    void ctx;
    void ruleId;
    return this.alertCount;
  }
}

/** 目标存在性校验的假实现。 */
class StubAlertTargetResolver implements AlertTargetResolver {
  readonly seen: { targetType: string; targetId: string }[] = [];

  constructor(private readonly present: readonly string[] = []) {}

  async exists(ctx: RequestContext, targetType: string, targetId: string): Promise<boolean> {
    void ctx;
    this.seen.push({ targetType, targetId });
    return this.present.includes(targetId);
  }
}

/** 审计写入的假实现。 */
class StubAuditSink implements AuditSink {
  readonly events: AuditEvent[] = [];

  async record(ctx: unknown, event: AuditEvent): Promise<void> {
    void ctx;
    this.events.push(event);
  }
}

describe("告警规则用例", () => {
  describe("ListAlertRulesUseCase", () => {
    it("TC-ALERTRULE-1 返回分页元数据与规则视图", async () => {
      const repository = new StubAlertRuleRepository({ items: [ruleEntry()], total: 1 });
      const useCase = new ListAlertRulesUseCase(repository);

      const result = await useCase.execute({ page: 1, page_size: 20 }, requestContext());

      expect(result.items).toHaveLength(1);
      expect(result.items[0]?.id).toBe(RULE_ID);
      expect(result.page).toBe(1);
      expect(result.page_size).toBe(20);
      expect(result.total).toBe(1);
      expect(result.has_next).toBe(false);
    });

    it("TC-ALERTRULE-2 `has_next` 按 `page * page_size < total` 计算", async () => {
      const repository = new StubAlertRuleRepository({ items: [ruleEntry()], total: 45 });
      const useCase = new ListAlertRulesUseCase(repository);

      const result = await useCase.execute({ page: 1, page_size: 20 }, requestContext());

      expect(result.has_next).toBe(true);
    });
  });

  describe("CreateAlertRuleUseCase", () => {
    it("TC-ALERTRULE-3 落库的规则 id 是 `alr_` 前缀", async () => {
      const repository = new StubAlertRuleRepository();
      const useCase = new CreateAlertRuleUseCase(
        repository,
        new StubAlertTargetResolver(),
        new StubAuditSink(),
      );

      await useCase.execute(ruleInput(), requestContext());

      expect(repository.inserted).toHaveLength(1);
      expect(repository.inserted[0]?.id).toMatch(/^alr_[0-9A-HJKMNP-TV-Z]{26}$/);
    });

    it("TC-ALERTRULE-4 `expr` 由平台按 `metric` + `window_sec` 预置并展开窗口（R-07 / R-08）", async () => {
      const repository = new StubAlertRuleRepository();
      const useCase = new CreateAlertRuleUseCase(
        repository,
        new StubAlertTargetResolver(),
        new StubAuditSink(),
      );

      await useCase.execute(ruleInput({ window_sec: 600 }), requestContext());

      expect(repository.inserted[0]?.expr).toBe(buildAlertExpr("error_rate", 600));
      expect(repository.inserted[0]?.expr).toContain("[10m]");
    });

    it("TC-ALERTRULE-5 `created_by` 取自 `ctx.subject`（R-03：不允许为空）", async () => {
      const repository = new StubAlertRuleRepository();
      const useCase = new CreateAlertRuleUseCase(
        repository,
        new StubAlertTargetResolver(),
        new StubAuditSink(),
      );

      await useCase.execute(ruleInput(), requestContext());

      expect(repository.inserted[0]?.created_by).toBe(FIXTURE.subject);
    });

    it("TC-ALERTRULE-6 省略 `channels` / `enabled` 时取默认值", async () => {
      const repository = new StubAlertRuleRepository();
      const useCase = new CreateAlertRuleUseCase(
        repository,
        new StubAlertTargetResolver(),
        new StubAuditSink(),
      );

      await useCase.execute(ruleInput(), requestContext());

      expect(repository.inserted[0]?.channels).toEqual([]);
      expect(repository.inserted[0]?.enabled).toBe(true);
    });

    it("TC-ALERTRULE-7 监控目标不存在时被拒（`10001`，`details.field=target_id`）", async () => {
      const repository = new StubAlertRuleRepository();
      const useCase = new CreateAlertRuleUseCase(
        repository,
        new StubAlertTargetResolver([]),
        new StubAuditSink(),
      );

      await expect(
        useCase.execute(
          ruleInput({ target_type: "agent", target_id: FIXTURE.agent_id }),
          requestContext(),
        ),
      ).rejects.toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
        details: { field: "target_id" },
      });
      expect(repository.inserted).toHaveLength(0);
    });

    it("TC-ALERTRULE-8 监控目标存在时放行", async () => {
      const repository = new StubAlertRuleRepository();
      const useCase = new CreateAlertRuleUseCase(
        repository,
        new StubAlertTargetResolver([FIXTURE.agent_id]),
        new StubAuditSink(),
      );

      await useCase.execute(
        ruleInput({ target_type: "agent", target_id: FIXTURE.agent_id }),
        requestContext(),
      );

      expect(repository.inserted).toHaveLength(1);
    });

    it("TC-ALERTRULE-9 非法通知渠道被拒（`10001`，`details.field=channels`）", async () => {
      const repository = new StubAlertRuleRepository();
      const useCase = new CreateAlertRuleUseCase(
        repository,
        new StubAlertTargetResolver(),
        new StubAuditSink(),
      );

      await expect(
        useCase.execute(ruleInput({ channels: ["sms"] }), requestContext()),
      ).rejects.toMatchObject({
        code: ERROR_CODES.INVALID_PARAM,
        details: { field: "channels" },
      });
    });

    it("TC-ALERTRULE-10 语义非法（比率类阈值越界）时用例**不**被调用（`10001`）", async () => {
      const repository = new StubAlertRuleRepository();
      const useCase = new CreateAlertRuleUseCase(
        repository,
        new StubAlertTargetResolver(),
        new StubAuditSink(),
      );

      await expect(
        useCase.execute(ruleInput({ threshold: 5 }), requestContext()),
      ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_PARAM });
      expect(repository.inserted).toHaveLength(0);
    });

    it("TC-ALERTRULE-11 写审计 `alert_rule.create`，detail 带 `changed_fields` 与 `after`", async () => {
      const repository = new StubAlertRuleRepository();
      const audit = new StubAuditSink();
      const useCase = new CreateAlertRuleUseCase(repository, new StubAlertTargetResolver(), audit);

      await useCase.execute(ruleInput(), requestContext());

      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.action).toBe("alert_rule.create");
      expect(audit.events[0]?.resource_type).toBe("alert_rule");
      expect(audit.events[0]?.resource_id).toBe(repository.inserted[0]?.id);
      expect(audit.events[0]?.detail?.["changed_fields"]).toBeDefined();
      expect(audit.events[0]?.detail?.["after"]).toBeDefined();
    });
  });

  describe("UpdateAlertRuleUseCase", () => {
    it("TC-ALERTRULE-12 规则不存在时回 `10004`（404）", async () => {
      const repository = new StubAlertRuleRepository({ items: [], total: 0 }, null);
      const useCase = new UpdateAlertRuleUseCase(
        repository,
        new StubAlertTargetResolver(),
        new StubAuditSink(),
      );

      await expect(
        useCase.execute({ rule_id: RULE_ID, ...ruleInput() }, requestContext()),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
    });

    it("TC-ALERTRULE-13 省略 `channels` / `enabled` 时保留原值", async () => {
      const repository = new StubAlertRuleRepository(undefined, ruleEntry({ channels: ["email"] }));
      const useCase = new UpdateAlertRuleUseCase(
        repository,
        new StubAlertTargetResolver(),
        new StubAuditSink(),
      );

      const result = await useCase.execute({ rule_id: RULE_ID, ...ruleInput() }, requestContext());

      expect(result.channels).toEqual(["email"]);
      expect(repository.updated[0]?.entry.channels).toEqual(["email"]);
    });

    it("TC-ALERTRULE-14 `metric` 或 `window_sec` 变化时重新预置 `expr`", async () => {
      const repository = new StubAlertRuleRepository();
      const useCase = new UpdateAlertRuleUseCase(
        repository,
        new StubAlertTargetResolver(),
        new StubAuditSink(),
      );

      await useCase.execute(
        { rule_id: RULE_ID, ...ruleInput({ metric: "qps", window_sec: 60 }) },
        requestContext(),
      );

      expect(repository.updated[0]?.entry.expr).toBe(buildAlertExpr("qps", 60));
      expect(repository.updated[0]?.entry.expr).toContain("[1m]");
    });

    it("TC-ALERTRULE-15 写审计 `alert_rule.update`，detail 带 `before` / `after` / `changed_fields`", async () => {
      const repository = new StubAlertRuleRepository();
      const audit = new StubAuditSink();
      const useCase = new UpdateAlertRuleUseCase(repository, new StubAlertTargetResolver(), audit);

      await useCase.execute(
        { rule_id: RULE_ID, ...ruleInput({ threshold: 0.1 }) },
        requestContext(),
      );

      expect(audit.events[0]?.action).toBe("alert_rule.update");
      expect(audit.events[0]?.detail?.["before"]).toBeDefined();
      expect(audit.events[0]?.detail?.["after"]).toBeDefined();
      expect(audit.events[0]?.detail?.["changed_fields"]).toContain("threshold");
    });
  });

  describe("DeleteAlertRuleUseCase", () => {
    it("TC-ALERTRULE-16 规则不存在时回 `10004`（404），且不写审计", async () => {
      const repository = new StubAlertRuleRepository({ items: [], total: 0 }, null);
      const audit = new StubAuditSink();
      const useCase = new DeleteAlertRuleUseCase(repository, audit);

      await expect(useCase.execute({ rule_id: RULE_ID }, requestContext())).rejects.toMatchObject({
        code: ERROR_CODES.NOT_FOUND,
      });
      expect(audit.events).toHaveLength(0);
    });

    it("TC-ALERTRULE-17 删除规则并写审计 `alert_rule.delete`，detail 带级联计数", async () => {
      const repository = new StubAlertRuleRepository();
      repository.alertCount = 3;
      const audit = new StubAuditSink();
      const useCase = new DeleteAlertRuleUseCase(repository, audit);

      const result = await useCase.execute({ rule_id: RULE_ID }, requestContext());

      expect(repository.deleted).toEqual([RULE_ID]);
      expect(result.rule_id).toBe(RULE_ID);
      expect(result.cascade).toBe(3);
      expect(audit.events[0]?.action).toBe("alert_rule.delete");
      expect(audit.events[0]?.detail?.["cascade"]).toBe(3);
    });
  });
});

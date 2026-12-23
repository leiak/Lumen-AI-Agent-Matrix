/**
 * 告警实例用例测试（列表 + 确认）。
 *
 * 覆盖的契约：
 *   - `docs/platform/alert-rules.md` R-13（实例是规则值的快照）、R-22（`resolved` 是终态）、
 *     R-23（ack **幂等**）、R-24（ack 不改变 `started_at`）、R-25（ack 从告警反查 `project_id`）；
 *   - `docs/platform/audit-events.md` §5 / §6（`alert.ack` 的动作名与 detail 键集合：
 *     `rule_id` / `severity` / `metric` / `metric_value` / `threshold`）；
 *   - C-10（租户边界只来自 `ctx`）。
 *
 * 用例编号：TC-ALERT-1 ~ TC-ALERT-10。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AlertEntry,
  AlertFilters,
  AlertPage,
  AlertRepository,
} from "../../src/application/alerting/alert.repository";
import { AckAlertUseCase, ListAlertsUseCase } from "../../src/application/alerting/alert.usecase";
import type {
  AlertRuleEntry,
  AlertRulePage,
  AlertRuleRepository,
} from "../../src/application/alerting/alert-rule.repository";
import type { AuditEvent, AuditSink } from "../../src/application/audit/audit-sink";
import type { AlertStatus } from "../../src/domain/alerting/alert-metric";
import { FIXTURE, requestContext } from "../support/fakes";

const ALERT_ID = "alt_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const RULE_ID = "alr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 造一条告警实例。 */
function alertEntry(overrides: Partial<AlertEntry> = {}): AlertEntry {
  return {
    id: ALERT_ID,
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    rule_id: RULE_ID,
    target_type: "project",
    target_id: undefined,
    severity: "warning",
    status: "firing",
    message: "错误率 0.09 超过阈值 0.05",
    metric_value: 0.09,
    started_at: "2026-12-19T08:00:00.000Z",
    resolved_at: undefined,
    ack_by: undefined,
    ack_at: undefined,
    created_at: "2026-12-19T08:00:00.000Z",
    ...overrides,
  };
}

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
    expr: "sum(rate(...))",
    enabled: true,
    created_by: FIXTURE.subject,
    created_at: "2026-12-19T08:00:00.000Z",
    updated_at: "2026-12-19T08:00:00.000Z",
    ...overrides,
  };
}

/** 告警仓储的假实现。 */
class StubAlertRepository implements AlertRepository {
  readonly seen: { filters: AlertFilters; page: number; pageSize: number }[] = [];
  readonly acks: { alertId: string; ackBy: string; ackAt: string }[] = [];
  /**
   * 模拟"UPDATE 影响了 0 行"：写的同时状态被**别处**改了。
   * 取值就是并发窗口里实例变成的新状态；`undefined` 表示不模拟。
   */
  raceOutcome: AlertStatus | undefined;

  constructor(
    private readonly page: AlertPage = { items: [alertEntry()], total: 1 },
    private existing: AlertEntry | null = alertEntry(),
  ) {}

  async list(
    ctx: RequestContext,
    filters: AlertFilters,
    page: number,
    pageSize: number,
  ): Promise<AlertPage> {
    void ctx;
    this.seen.push({ filters, page, pageSize });
    return this.page;
  }

  async find(ctx: RequestContext, alertId: string): Promise<AlertEntry | null> {
    void ctx;
    return this.existing?.id === alertId ? this.existing : null;
  }

  async ack(
    ctx: RequestContext,
    alertId: string,
    ackBy: string,
    ackAt: string,
  ): Promise<AlertEntry | null> {
    void ctx;
    if (this.existing?.id !== alertId) {
      return null;
    }
    if (this.raceOutcome !== undefined) {
      // 并发窗口：别人先改掉了状态，本次写入影响了 0 行。
      this.existing = { ...this.existing, status: this.raceOutcome };
      return null;
    }
    this.acks.push({ alertId, ackBy, ackAt });
    return { ...this.existing, status: "acked", ack_by: ackBy, ack_at: ackAt };
  }
}

/** 规则仓储的假实现（ack 的审计详情要读规则里的 `metric` / `threshold`）。 */
class StubAlertRuleRepository implements AlertRuleRepository {
  constructor(private readonly existing: AlertRuleEntry | null = ruleEntry()) {}

  async list(ctx: RequestContext, page: number, pageSize: number): Promise<AlertRulePage> {
    void ctx;
    void page;
    void pageSize;
    return { items: this.existing === null ? [] : [this.existing], total: 1 };
  }

  async find(ctx: RequestContext, ruleId: string): Promise<AlertRuleEntry | null> {
    void ctx;
    return this.existing?.id === ruleId ? this.existing : null;
  }

  async insert(ctx: RequestContext, entry: AlertRuleEntry): Promise<void> {
    void ctx;
    void entry;
    throw new Error("insert 不在本用例的测试范围内");
  }

  async update(
    ctx: RequestContext,
    ruleId: string,
    entry: AlertRuleEntry,
  ): Promise<AlertRuleEntry | null> {
    void ctx;
    void ruleId;
    void entry;
    return null;
  }

  async delete(ctx: RequestContext, ruleId: string): Promise<string | null> {
    void ctx;
    void ruleId;
    return null;
  }

  async countAlerts(ctx: RequestContext, ruleId: string): Promise<number> {
    void ctx;
    void ruleId;
    return 0;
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

describe("告警实例用例", () => {
  describe("ListAlertsUseCase", () => {
    it("TC-ALERT-1 返回分页元数据与告警视图", async () => {
      const repository = new StubAlertRepository();
      const useCase = new ListAlertsUseCase(repository);

      const result = await useCase.execute(
        { filters: {}, page: 1, page_size: 20 },
        requestContext(),
      );

      expect(result.items).toHaveLength(1);
      expect(result.items[0]?.id).toBe(ALERT_ID);
      expect(result.items[0]?.rule_id).toBe(RULE_ID);
      expect(result.total).toBe(1);
      expect(result.has_next).toBe(false);
    });

    it("TC-ALERT-2 过滤条件原样透传给仓储", async () => {
      const repository = new StubAlertRepository();
      const useCase = new ListAlertsUseCase(repository);

      await useCase.execute(
        {
          filters: { status: "firing", severity: "critical", target_id: FIXTURE.agent_id },
          page: 2,
          page_size: 10,
        },
        requestContext(),
      );

      expect(repository.seen[0]?.filters).toEqual({
        status: "firing",
        severity: "critical",
        target_id: FIXTURE.agent_id,
      });
      expect(repository.seen[0]?.page).toBe(2);
      expect(repository.seen[0]?.pageSize).toBe(10);
    });
  });

  describe("AckAlertUseCase", () => {
    it("TC-ALERT-3 `firing` → `acked`，写 `ack_by` / `ack_at`", async () => {
      const repository = new StubAlertRepository();
      const useCase = new AckAlertUseCase(
        repository,
        new StubAlertRuleRepository(),
        new StubAuditSink(),
      );

      const result = await useCase.execute({ alert_id: ALERT_ID }, requestContext());

      expect(result.status).toBe("acked");
      expect(result.ack_by).toBe(FIXTURE.subject);
      expect(typeof result.ack_at).toBe("string");
      expect(repository.acks).toHaveLength(1);
    });

    it("TC-ALERT-4 ack **不**改变 `started_at`（R-24）", async () => {
      const repository = new StubAlertRepository();
      const useCase = new AckAlertUseCase(
        repository,
        new StubAlertRuleRepository(),
        new StubAuditSink(),
      );

      const result = await useCase.execute({ alert_id: ALERT_ID }, requestContext());

      expect(result.started_at).toBe("2026-12-19T08:00:00.000Z");
    });

    it("TC-ALERT-5 写审计 `alert.ack`，detail 含 `rule_id` / `severity` / `metric` / `threshold`", async () => {
      const repository = new StubAlertRepository();
      const audit = new StubAuditSink();
      const useCase = new AckAlertUseCase(repository, new StubAlertRuleRepository(), audit);

      await useCase.execute({ alert_id: ALERT_ID }, requestContext());

      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]?.action).toBe("alert.ack");
      expect(audit.events[0]?.resource_type).toBe("alert");
      expect(audit.events[0]?.resource_id).toBe(ALERT_ID);
      expect(audit.events[0]?.detail?.["rule_id"]).toBe(RULE_ID);
      expect(audit.events[0]?.detail?.["severity"]).toBe("warning");
      expect(audit.events[0]?.detail?.["metric"]).toBe("error_rate");
      expect(audit.events[0]?.detail?.["threshold"]).toBe(0.05);
      expect(audit.events[0]?.detail?.["metric_value"]).toBe(0.09);
    });

    it("TC-ALERT-6 已 `acked` 的告警再次确认是**幂等**的（R-23）：不报错、不重复写审计", async () => {
      const repository = new StubAlertRepository(undefined, alertEntry({ status: "acked" }));
      const audit = new StubAuditSink();
      const useCase = new AckAlertUseCase(repository, new StubAlertRuleRepository(), audit);

      const result = await useCase.execute({ alert_id: ALERT_ID }, requestContext());

      expect(result.status).toBe("acked");
      expect(repository.acks).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("TC-ALERT-7 已 `resolved`（终态）的告警不可确认 → `10005 CONFLICT`（409）", async () => {
      const repository = new StubAlertRepository(undefined, alertEntry({ status: "resolved" }));
      const audit = new StubAuditSink();
      const useCase = new AckAlertUseCase(repository, new StubAlertRuleRepository(), audit);

      await expect(useCase.execute({ alert_id: ALERT_ID }, requestContext())).rejects.toMatchObject(
        { code: ERROR_CODES.CONFLICT },
      );
      expect(repository.acks).toHaveLength(0);
      expect(audit.events).toHaveLength(0);
    });

    it("TC-ALERT-8 告警不存在时回 `10004`（404）", async () => {
      const repository = new StubAlertRepository(undefined, null);
      const useCase = new AckAlertUseCase(
        repository,
        new StubAlertRuleRepository(),
        new StubAuditSink(),
      );

      await expect(useCase.execute({ alert_id: ALERT_ID }, requestContext())).rejects.toMatchObject(
        { code: ERROR_CODES.NOT_FOUND },
      );
    });

    it("TC-ALERT-9 并发窗口里实例已被别人确认 → 幂等返回，且**不**写第二条审计", async () => {
      const repository = new StubAlertRepository();
      repository.raceOutcome = "acked";
      const audit = new StubAuditSink();
      const useCase = new AckAlertUseCase(repository, new StubAlertRuleRepository(), audit);

      const result = await useCase.execute({ alert_id: ALERT_ID }, requestContext());

      expect(result.status).toBe("acked");
      expect(audit.events).toHaveLength(0);
    });

    it("TC-ALERT-10 并发窗口里实例已被恢复（`resolved`）→ `10005`（409）", async () => {
      const repository = new StubAlertRepository();
      repository.raceOutcome = "resolved";
      const useCase = new AckAlertUseCase(
        repository,
        new StubAlertRuleRepository(),
        new StubAuditSink(),
      );

      await expect(useCase.execute({ alert_id: ALERT_ID }, requestContext())).rejects.toMatchObject(
        { code: ERROR_CODES.CONFLICT },
      );
    });
  });
});

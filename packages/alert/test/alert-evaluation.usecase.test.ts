/**
 * 告警评估**用例**的测试——重点是**降级矩阵**。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` §6（去抖）、§7（生命周期）、§10（通知）、
 *     §12（R-43 ~ R-48）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 5（分批不截断）、决策 8（计数与状态同事务）、决策 11（通知幂等键）、
 *     决策 12（**查询失败 ≠ 条件不满足**）、决策 13（审计与 outbox）。
 *
 * ## 这一层要证明什么
 *
 * 引擎最贵的一类事故是"**把故障读成了业务状态**"。一次指标后端抖动，
 * 如果被读成"条件不满足"，M=3 的恢复去抖会在三轮后把**全平台**的
 * `firing` 实例判成 `resolved`——一次抖动引发全平台假恢复。
 *
 * 所以下面把六种输入逐格断言：
 *
 * | 输入                     | 引擎必须做的事                     |
 * | ------------------------ | ---------------------------------- |
 * | 有值且超阈值             | 条件满足 → 建实例 → 通知           |
 * | 有值但未超阈值           | 条件不满足 → 不建实例              |
 * | 查询成功但**无结果**     | 按 0 处理 → 条件不满足             |
 * | 查询**失败**（抛错）     | 本轮失败 → **不产生任何状态变更**  |
 * | 目标集合为空             | **跳过**（不是"条件不满足"）       |
 * | 目标 ID 非法             | 本轮失败（不是"跳过"）             |
 *
 * 用例编号：TC-ALERT-UC-1 ~ TC-ALERT-UC-20。
 */

import type { MetricQueryPort } from "@agentvisor/metrics";
import {
  EvaluateAlertRulesUseCase,
  type AlertChannelDeliveryResult,
  type AlertCommit,
  type AlertEvaluationInstance,
  type AlertEvaluationRule,
  type AlertEvaluationStore,
  type AlertNotificationChannel,
  type AlertNotificationPayload,
  type AlertTargetResolverPort,
  type AlertTenantScope,
} from "@agentvisor/alert/application";
import type { AlertTargetBinding } from "@agentvisor/alert/domain";

const ULID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const TENANT_ID = `tn_${ULID}`;
const PROJECT_ID = `prj_${ULID}`;
const RULE_ID = `alr_${ULID}`;
const ALERT_ID = `alt_${ULID}`;
const AGENT_ID = `agt_${ULID}`;

const CTX: AlertTenantScope = { tenant_id: TENANT_ID };

function agentId(index: number): string {
  return `agt_${String(index).padStart(26, "0")}`;
}

function makeRule(overrides: Partial<AlertEvaluationRule> = {}): AlertEvaluationRule {
  return {
    id: RULE_ID,
    tenant_id: TENANT_ID,
    project_id: PROJECT_ID,
    name: "错误率超阈值",
    target_type: "agent",
    target_id: AGENT_ID,
    metric: "error_rate",
    operator: "gt",
    threshold: 0.5,
    window_sec: 300,
    severity: "critical",
    channels: ["console"],
    strike_count: 0,
    recovery_count: 0,
    ...overrides,
  };
}

function makeInstance(overrides: Partial<AlertEvaluationInstance> = {}): AlertEvaluationInstance {
  return {
    id: ALERT_ID,
    rule_id: RULE_ID,
    status: "firing",
    started_at: "2026-12-20T08:00:00.000Z",
    ack_by: undefined,
    ack_at: undefined,
    metric_value: 0.9,
    message: "触发",
    notify_state: {},
    ...overrides,
  };
}

/** 假存储：记录每一次提交与回写。 */
class FakeStore implements AlertEvaluationStore {
  rules: AlertEvaluationRule[] = [];
  /** 活跃实例按**规则**存放——R-36：一条规则最多一条活跃实例。 */
  instances = new Map<string, AlertEvaluationInstance>();
  commits: AlertCommit[] = [];
  notificationResults: {
    readonly alertId: string;
    readonly results: readonly AlertChannelDeliveryResult[];
  }[] = [];
  commitError: Error | undefined;

  async listEnabledRules(_ctx: AlertTenantScope): Promise<readonly AlertEvaluationRule[]> {
    return this.rules;
  }

  async findActiveInstance(
    _ctx: AlertTenantScope,
    ruleId: string,
  ): Promise<AlertEvaluationInstance | undefined> {
    return this.instances.get(ruleId);
  }

  async commit(
    _ctx: AlertTenantScope,
    mutation: AlertCommit,
  ): Promise<AlertEvaluationInstance | undefined> {
    if (this.commitError !== undefined) {
      throw this.commitError;
    }
    this.commits.push(mutation);
    if (mutation.action === "none") {
      return undefined;
    }
    const instance = makeInstance({
      rule_id: mutation.rule.id,
      status: "firing",
    });
    this.instances.set(mutation.rule.id, instance);
    return instance;
  }

  async recordNotificationResults(
    _ctx: AlertTenantScope,
    alertId: string,
    results: readonly AlertChannelDeliveryResult[],
  ): Promise<void> {
    this.notificationResults.push({ alertId, results });
  }
}

/** 假目标解析器。 */
class FakeTargets implements AlertTargetResolverPort {
  binding: AlertTargetBinding = {
    tenant_id: TENANT_ID,
    project_id: PROJECT_ID,
    agent_ids: [AGENT_ID],
    deployment_id: undefined,
  };

  async resolve(_ctx: AlertTenantScope, _rule: AlertEvaluationRule): Promise<AlertTargetBinding> {
    return this.binding;
  }
}

/** 假指标后端：记录查询并回放预置结果。 */
class FakeMetrics implements MetricQueryPort {
  queries: string[] = [];
  value: number | null = 0.9;
  error: Error | undefined;

  async queryRange(): Promise<readonly never[]> {
    return [];
  }

  async queryInstant(query: { readonly expr: string }): Promise<number | null> {
    this.queries.push(query.expr);
    if (this.error !== undefined) {
      throw this.error;
    }
    return this.value;
  }
}

/** 假通知渠道。 */
class FakeChannel implements AlertNotificationChannel {
  readonly name = "console" as const;
  payloads: AlertNotificationPayload[] = [];
  error: Error | undefined;

  async deliver(payload: AlertNotificationPayload): Promise<void> {
    this.payloads.push(payload);
    if (this.error !== undefined) {
      throw this.error;
    }
  }
}

const OPTIONS = {
  maxAlternationEntries: 50,
  maxQueryConcurrency: 8,
  queryTimeoutMs: 5000,
};

describe("降级矩阵：指标查询的六种结果", () => {
  let store: FakeStore;
  let targets: FakeTargets;
  let metrics: FakeMetrics;
  let channel: FakeChannel;
  let usecase: EvaluateAlertRulesUseCase;

  beforeEach(() => {
    store = new FakeStore();
    targets = new FakeTargets();
    metrics = new FakeMetrics();
    channel = new FakeChannel();
    usecase = new EvaluateAlertRulesUseCase(store, targets, metrics, [channel], OPTIONS);
  });

  it("TC-ALERT-UC-1：有值且超阈值 → 第 1 轮只加计数，不建实例", async () => {
    store.rules = [makeRule()];
    const summary = await usecase.evaluateTenant(CTX);
    expect(store.commits[0]?.action).toBe("none");
    expect(store.commits[0]?.strike_count).toBe(1);
    expect(summary.changed).toBe(0);
    expect(summary.notified).toBe(0);
  });

  it("TC-ALERT-UC-2：有值且超阈值 → 第 2 轮建实例并通知", async () => {
    store.rules = [makeRule({ strike_count: 1 })];
    const summary = await usecase.evaluateTenant(CTX);
    expect(store.commits[0]?.action).toBe("create");
    expect(store.commits[0]?.transition).toBe("firing");
    expect(summary.changed).toBe(1);
    expect(summary.notified).toBe(1);
    expect(channel.payloads).toHaveLength(1);
  });

  it("TC-ALERT-UC-3：查询成功但**无结果**（null）→ 按 0 处理，条件不满足", async () => {
    metrics.value = null;
    store.rules = [makeRule()];
    const summary = await usecase.evaluateTenant(CTX);
    // `gt 0.5`：0 不满足 → 本轮只是把恢复计数 +1
    expect(store.commits[0]?.action).toBe("none");
    expect(store.commits[0]?.recovery_count).toBe(1);
    expect(summary.changed).toBe(0);
  });

  it("TC-ALERT-UC-4：查询**失败**（抛错）→ 本轮不产生任何状态变更", async () => {
    metrics.error = new Error("指标后端不可用");
    store.rules = [makeRule()];
    const summary = await usecase.evaluateTenant(CTX);
    expect(store.commits).toHaveLength(0);
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0]?.rule_id).toBe(RULE_ID);
    expect(summary.failures[0]?.message).toContain("指标查询失败");
  });

  it("TC-ALERT-UC-5：查询失败**不得**被读成条件不满足（不推进恢复计数）", async () => {
    metrics.error = new Error("指标后端不可用");
    store.rules = [makeRule({ recovery_count: 2 })];
    store.instances.set(RULE_ID, makeInstance());
    await usecase.evaluateTenant(CTX);
    // 关键断言：计数**一个都没动**——否则下一轮就会误判成"已恢复"
    expect(store.commits).toHaveLength(0);
  });

  it("TC-ALERT-UC-6：目标集合为空 → **跳过**（不是条件不满足，也不算失败）", async () => {
    targets.binding = {
      tenant_id: TENANT_ID,
      project_id: PROJECT_ID,
      agent_ids: [],
      deployment_id: undefined,
    };
    store.rules = [makeRule()];
    const summary = await usecase.evaluateTenant(CTX);
    expect(summary.skipped).toBe(1);
    expect(summary.failures).toHaveLength(0);
    expect(metrics.queries).toHaveLength(0);
    expect(store.commits).toHaveLength(0);
  });

  it("TC-ALERT-UC-7：目标 ID 非法 → 本轮**失败**（不静默跳过）", async () => {
    targets.binding = {
      tenant_id: TENANT_ID,
      project_id: PROJECT_ID,
      agent_ids: ["agt_非法"],
      deployment_id: undefined,
    };
    store.rules = [makeRule()];
    const summary = await usecase.evaluateTenant(CTX);
    expect(summary.skipped).toBe(0);
    expect(summary.failures).toHaveLength(1);
    expect(store.commits).toHaveLength(0);
  });
});

describe("分批：超长 alternation **不截断**", () => {
  it("TC-ALERT-UC-8：120 个目标 → 3 批查询，且每一批都被查", async () => {
    const targets2 = new FakeTargets();
    targets2.binding = {
      tenant_id: TENANT_ID,
      project_id: PROJECT_ID,
      agent_ids: Array.from({ length: 120 }, (_u, index) => agentId(index + 1)),
      deployment_id: undefined,
    };
    const metrics2 = new FakeMetrics();
    const store2 = new FakeStore();
    store2.rules = [makeRule({ strike_count: 1 })];
    const usecase = new EvaluateAlertRulesUseCase(store2, targets2, metrics2, [], OPTIONS);
    await usecase.evaluateTenant(CTX);
    expect(metrics2.queries).toHaveLength(3);
    // 三批合起来覆盖 120 个目标
    const covered = new Set<string>();
    for (const expr of metrics2.queries) {
      const alternation = /agent_id=~"([^"]*)"/.exec(expr)?.[1] ?? "";
      for (const entry of alternation.split("|")) {
        covered.add(entry);
      }
    }
    expect(covered.size).toBe(120);
  });

  it("TC-ALERT-UC-9：**任一批**满足即视为满足（存在一个超标目标）", async () => {
    const targets2 = new FakeTargets();
    targets2.binding = {
      tenant_id: TENANT_ID,
      project_id: PROJECT_ID,
      agent_ids: Array.from({ length: 60 }, (_u, index) => agentId(index + 1)),
      deployment_id: undefined,
    };
    const metrics2 = new FakeMetrics();
    let call = 0;
    metrics2.queryInstant = async (query: { readonly expr: string }): Promise<number | null> => {
      metrics2.queries.push(query.expr);
      call += 1;
      // 第一批不满足，第二批满足
      return call === 1 ? 0.1 : 0.9;
    };
    const store2 = new FakeStore();
    store2.rules = [makeRule({ strike_count: 1 })];
    const usecase = new EvaluateAlertRulesUseCase(store2, targets2, metrics2, [], OPTIONS);
    await usecase.evaluateTenant(CTX);
    expect(store2.commits[0]?.action).toBe("create");
  });

  it("TC-ALERT-UC-10：上报的 `metric_value` 取**最严重的那个**（gt 类取最大值）", async () => {
    const targets2 = new FakeTargets();
    targets2.binding = {
      tenant_id: TENANT_ID,
      project_id: PROJECT_ID,
      agent_ids: Array.from({ length: 60 }, (_u, index) => agentId(index + 1)),
      deployment_id: undefined,
    };
    const metrics2 = new FakeMetrics();
    let call = 0;
    metrics2.queryInstant = async (query: { readonly expr: string }): Promise<number | null> => {
      metrics2.queries.push(query.expr);
      call += 1;
      return call === 1 ? 0.6 : 0.95;
    };
    const store2 = new FakeStore();
    store2.rules = [makeRule({ strike_count: 1, operator: "gt", threshold: 0.5 })];
    const usecase = new EvaluateAlertRulesUseCase(store2, targets2, metrics2, [], OPTIONS);
    await usecase.evaluateTenant(CTX);
    expect(metrics2.queries).toHaveLength(2);
    expect(store2.commits[0]?.metric_value).toBe(0.95);
  });
});

describe("通知（R-32 ~ R-38 / 决策 11）", () => {
  let store: FakeStore;
  let metrics: FakeMetrics;
  let channel: FakeChannel;

  beforeEach(() => {
    store = new FakeStore();
    metrics = new FakeMetrics();
    channel = new FakeChannel();
  });

  it("TC-ALERT-UC-11：`channels` 为空 → 评估照常，只是**不通知**", async () => {
    store.rules = [makeRule({ strike_count: 1, channels: [] })];
    const usecase = new EvaluateAlertRulesUseCase(store, new FakeTargets(), metrics, [], OPTIONS);
    const summary = await usecase.evaluateTenant(CTX);
    expect(store.commits[0]?.action).toBe("create");
    expect(store.commits[0]?.notify_channels).toEqual([]);
    expect(summary.notified).toBe(0);
  });

  it("TC-ALERT-UC-12：通知幂等键是 `(alert_id, 状态迁移)`", async () => {
    store.rules = [makeRule({ strike_count: 1 })];
    const usecase = new EvaluateAlertRulesUseCase(
      store,
      new FakeTargets(),
      metrics,
      [channel],
      OPTIONS,
    );
    await usecase.evaluateTenant(CTX);
    expect(channel.payloads[0]?.idempotency_key).toBe(`${ALERT_ID}:firing`);
  });

  it("TC-ALERT-UC-13：投递结果被**回写** `notify_state`", async () => {
    store.rules = [makeRule({ strike_count: 1 })];
    const usecase = new EvaluateAlertRulesUseCase(
      store,
      new FakeTargets(),
      metrics,
      [channel],
      OPTIONS,
    );
    await usecase.evaluateTenant(CTX);
    expect(store.notificationResults).toHaveLength(1);
    expect(store.notificationResults[0]?.alertId).toBe(ALERT_ID);
    expect(store.notificationResults[0]?.results[0]?.channel).toBe("console");
  });

  it("TC-ALERT-UC-14：投递失败**不影响**状态流转（实例照常建出来）", async () => {
    channel.error = new Error("投递目标不可达");
    store.rules = [makeRule({ strike_count: 1 })];
    const usecase = new EvaluateAlertRulesUseCase(
      store,
      new FakeTargets(),
      metrics,
      [channel],
      OPTIONS,
    );
    const summary = await usecase.evaluateTenant(CTX);
    expect(store.commits[0]?.action).toBe("create");
    expect(summary.changed).toBe(1);
    expect(store.notificationResults[0]?.results[0]?.state).toBe("failed");
  });

  it("TC-ALERT-UC-15：通知载荷带齐 R-38 要求的字段", async () => {
    store.rules = [makeRule({ strike_count: 1 })];
    const usecase = new EvaluateAlertRulesUseCase(
      store,
      new FakeTargets(),
      metrics,
      [channel],
      OPTIONS,
    );
    await usecase.evaluateTenant(CTX);
    const payload = channel.payloads[0];
    expect(payload?.rule_id).toBe(RULE_ID);
    expect(payload?.metric).toBe("error_rate");
    expect(payload?.threshold).toBe(0.5);
    expect(payload?.window_sec).toBe(300);
    expect(payload?.severity).toBe("critical");
    expect(payload?.transition).toBe("firing");
  });
});

describe("单条规则失败**不影响**其它规则（R-45 的规则级对应物）", () => {
  it("TC-ALERT-UC-16：一条规则失败，另一条照常评估", async () => {
    const store = new FakeStore();
    const metrics = new FakeMetrics();
    const badRule = makeRule({ id: `alr_${"2".repeat(26)}` });
    const goodRule = makeRule({ id: `alr_${"3".repeat(26)}`, strike_count: 1 });
    store.rules = [badRule, goodRule];

    // 第一条规则的目标非法 → 失败；第二条正常
    const targets = new FakeTargets();
    let call = 0;
    targets.resolve = async (): Promise<AlertTargetBinding> => {
      call += 1;
      if (call === 1) {
        return {
          tenant_id: TENANT_ID,
          project_id: PROJECT_ID,
          agent_ids: ["agt_非法"],
          deployment_id: undefined,
        };
      }
      return {
        tenant_id: TENANT_ID,
        project_id: PROJECT_ID,
        agent_ids: [AGENT_ID],
        deployment_id: undefined,
      };
    };

    const usecase = new EvaluateAlertRulesUseCase(store, targets, metrics, [], OPTIONS);
    const summary = await usecase.evaluateTenant(CTX);
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0]?.rule_id).toBe(badRule.id);
    expect(store.commits).toHaveLength(1);
    expect(store.commits[0]?.rule.id).toBe(goodRule.id);
  });

  it("TC-ALERT-UC-17：落库失败被记进 `failures`，不影响后续规则", async () => {
    const store = new FakeStore();
    store.rules = [
      makeRule({ id: `alr_${"4".repeat(26)}` }),
      makeRule({ id: `alr_${"5".repeat(26)}` }),
    ];
    store.commitError = new Error("死锁");
    const usecase = new EvaluateAlertRulesUseCase(
      store,
      new FakeTargets(),
      new FakeMetrics(),
      [],
      OPTIONS,
    );
    const summary = await usecase.evaluateTenant(CTX);
    expect(summary.failures).toHaveLength(2);
    expect(summary.failures[0]?.message).toContain("死锁");
  });

  it("TC-ALERT-UC-18：汇总计数与实际一致", async () => {
    const store = new FakeStore();
    store.rules = [makeRule({ strike_count: 1 }), makeRule({ id: `alr_${"6".repeat(26)}` })];
    const usecase = new EvaluateAlertRulesUseCase(
      store,
      new FakeTargets(),
      new FakeMetrics(),
      [],
      OPTIONS,
    );
    const summary = await usecase.evaluateTenant(CTX);
    expect(summary.rules).toBe(2);
    expect(summary.evaluated).toBe(2);
    expect(summary.changed).toBe(1);
  });
});

describe("实例生命周期", () => {
  it("TC-ALERT-UC-19：已有 `firing` 实例 → 更新，不新建（一条规则最多一条活跃实例）", async () => {
    const store = new FakeStore();
    store.rules = [makeRule()];
    store.instances.set(RULE_ID, makeInstance({ status: "firing" }));
    const usecase = new EvaluateAlertRulesUseCase(
      store,
      new FakeTargets(),
      new FakeMetrics(),
      [],
      OPTIONS,
    );
    await usecase.evaluateTenant(CTX);
    expect(store.commits[0]?.action).toBe("update");
    expect(store.commits[0]?.instance_id).toBe(ALERT_ID);
  });

  it("TC-ALERT-UC-20：`acked` 实例连续满足 → 回到 `firing`（清 ack 的事在存储层）", async () => {
    const store = new FakeStore();
    store.rules = [makeRule({ strike_count: 1 })];
    store.instances.set(RULE_ID, makeInstance({ status: "acked", ack_by: "0o2abc123" }));
    const usecase = new EvaluateAlertRulesUseCase(
      store,
      new FakeTargets(),
      new FakeMetrics(),
      [],
      OPTIONS,
    );
    await usecase.evaluateTenant(CTX);
    expect(store.commits[0]?.action).toBe("retrigger");
    expect(store.commits[0]?.transition).toBe("refiring");
  });
});

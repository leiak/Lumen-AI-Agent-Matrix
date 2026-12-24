/**
 * 告警评估的 **PostgreSQL 存储**测试（`alert_rules` + `alerts`）。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` §2 / §5（两张表的字段规范）、§6（去抖）、
 *     §7（R-22 ~ R-25 生命周期）、§10（R-33 `notify_state`）、§12（R-45 隔离）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 8（计数与状态**同事务**）、决策 9（生命周期与 ack 的处置）、
 *     决策 13（审计与 outbox）、决策 14（与 API 侧共用 SQL 片段常量）；
 *   - ADR-0010 决策 3（`dedupe_key` = `event_type` + `aggregate_type` + `aggregate_id` + 业务标识）；
 *   - 工程规范 ES-54（禁止 `SELECT *`）、ES-56（每条 SQL 都带 `tenant_id`）、ES-74（不直发 broker）。
 *
 * ## 这里断言的是**事务的原子性**
 *
 * 去抖计数与状态迁移必须**同生共死**。分开写就会出现"实例已恢复、计数没归零"
 * 的半写状态——下一次评估会把它当成"从未恢复"再走一遍 M=3 的去抖，
 * 于是恢复被推迟整整三轮。所以下面断言的是"这些写入在**同一个**事务里"。
 *
 * 用例编号：TC-ALERT-STORE-1 ~ TC-ALERT-STORE-18。
 */

import type {
  AlertCommit,
  AlertEvaluationRule,
  AlertTenantScope,
} from "@agentvisor/alert/application";

import { PostgresAlertEvaluationStore } from "../src/alert-evaluation.store";
import { createFakePool, findQuery, type ResponseRule } from "./helpers/fake-pool";

const ULID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const TENANT_ID = `tn_${ULID}`;
const PROJECT_ID = `prj_${ULID}`;
const RULE_ID = `alr_${ULID}`;
const AGENT_ID = `agt_${ULID}`;
const ALERT_ID = `alt_${ULID}`;

const CTX: AlertTenantScope = { tenant_id: TENANT_ID };

const INSTANCE_ROW = {
  id: ALERT_ID,
  rule_id: RULE_ID,
  status: "firing",
  started_at: new Date("2026-12-20T08:00:00.000Z"),
  ack_by: null,
  ack_at: null,
  metric_value: "0.9",
  message: "触发",
  notify_state: {},
};

const RULE_ROW = {
  id: RULE_ID,
  tenant_id: TENANT_ID,
  project_id: PROJECT_ID,
  name: "错误率超阈值",
  target_type: "agent",
  target_id: AGENT_ID,
  metric: "error_rate",
  operator: "gt",
  threshold: "0.5",
  window_sec: 300,
  severity: "critical",
  channels: ["console"],
  strike_count: 0,
  recovery_count: 0,
};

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

function makeCommit(overrides: Partial<AlertCommit> = {}): AlertCommit {
  return {
    rule: makeRule(),
    instance_id: undefined,
    strike_count: 0,
    recovery_count: 0,
    action: "create",
    metric_value: 0.9,
    message: "规则「错误率超阈值」触发",
    transition: "firing",
    resolved_at: undefined,
    notify_channels: ["console"],
    ...overrides,
  };
}

function makeStore(rules: readonly ResponseRule[] = []) {
  const fake = createFakePool([
    ...rules,
    { match: "INSERT INTO alerts", rows: [INSTANCE_ROW] },
    { match: "UPDATE alerts", rows: [INSTANCE_ROW] },
  ]);
  const store = new PostgresAlertEvaluationStore(fake.pool);
  return { fake, store };
}

describe("读规则", () => {
  it("TC-ALERT-STORE-1：只读**启用**的规则，且带 `tenant_id`（ES-56）", async () => {
    const { fake, store } = makeStore([{ match: "FROM alert_rules", rows: [RULE_ROW] }]);
    await store.listEnabledRules(CTX);
    const query = findQuery(fake.queries, "FROM alert_rules");
    expect(query?.sql).toContain("tenant_id = $1");
    expect(query?.sql).toContain("enabled = true");
    expect(query?.params).toEqual([TENANT_ID]);
  });

  it("TC-ALERT-STORE-2：SQL **不**用 `SELECT *`（ES-54）", async () => {
    const { fake, store } = makeStore([{ match: "FROM alert_rules", rows: [RULE_ROW] }]);
    await store.listEnabledRules(CTX);
    const query = findQuery(fake.queries, "FROM alert_rules");
    expect(query?.sql).not.toContain("SELECT *");
  });

  it("TC-ALERT-STORE-3：`NUMERIC` 阈值被转成**数字**（pg 默认返回字符串）", async () => {
    const { store } = makeStore([{ match: "FROM alert_rules", rows: [RULE_ROW] }]);
    const rules = await store.listEnabledRules(CTX);
    expect(rules[0]?.threshold).toBe(0.5);
    expect(typeof rules[0]?.threshold).toBe("number");
  });

  it("TC-ALERT-STORE-4：`channels` 不是数组时当成**无渠道**（R-32）", async () => {
    const { store } = makeStore([
      { match: "FROM alert_rules", rows: [{ ...RULE_ROW, channels: "console" }] },
    ]);
    const rules = await store.listEnabledRules(CTX);
    expect(rules[0]?.channels).toEqual([]);
  });

  it("TC-ALERT-STORE-5：没有规则 → 空数组", async () => {
    const { store } = makeStore([{ match: "FROM alert_rules", rows: [] }]);
    expect(await store.listEnabledRules(CTX)).toEqual([]);
  });
});

describe("找活跃实例", () => {
  it("TC-ALERT-STORE-6：只找 `firing` / `acked`（R-36）", async () => {
    const { fake, store } = makeStore([{ match: "FROM alerts", rows: [INSTANCE_ROW] }]);
    await store.findActiveInstance(CTX, RULE_ID);
    const query = findQuery(fake.queries, "FROM alerts");
    expect(query?.sql).toContain("status IN ('firing','acked')");
    expect(query?.params).toEqual([TENANT_ID, RULE_ID]);
  });

  it("TC-ALERT-STORE-7：没有活跃实例 → `undefined`", async () => {
    const { store } = makeStore([{ match: "FROM alerts", rows: [] }]);
    expect(await store.findActiveInstance(CTX, RULE_ID)).toBeUndefined();
  });

  it("TC-ALERT-STORE-8：`acked` 实例的 `ack_by` / `ack_at` 被读出来", async () => {
    const { store } = makeStore([
      {
        match: "FROM alerts",
        rows: [
          {
            ...INSTANCE_ROW,
            status: "acked",
            ack_by: "0o2abc123",
            ack_at: new Date("2026-12-20T08:05:00.000Z"),
          },
        ],
      },
    ]);
    const instance = await store.findActiveInstance(CTX, RULE_ID);
    expect(instance?.status).toBe("acked");
    expect(instance?.ack_by).toBe("0o2abc123");
    expect(instance?.ack_at).toBe("2026-12-20T08:05:00.000Z");
  });
});

describe("提交（同一事务）", () => {
  it("TC-ALERT-STORE-9：计数与实例、审计、outbox 在**同一个事务**里", async () => {
    const { fake, store } = makeStore();
    await store.commit(CTX, makeCommit());
    const begins = fake.queries.filter((item) => item.sql === "BEGIN");
    const commits = fake.queries.filter((item) => item.sql === "COMMIT");
    expect(begins).toHaveLength(1);
    expect(commits).toHaveLength(1);
    // 事务里包含：计数 → 实例 → 审计 → outbox
    const sqls = fake.queries.map((item) => item.sql);
    const counterIndex = sqls.findIndex((sql) => sql.includes("UPDATE alert_rules"));
    const instanceIndex = sqls.findIndex((sql) => sql.includes("INSERT INTO alerts"));
    const auditIndex = sqls.findIndex((sql) => sql.includes("INSERT INTO audit_events"));
    const outboxIndex = sqls.findIndex((sql) => sql.includes("INSERT INTO event_outbox"));
    expect(counterIndex).toBeGreaterThan(-1);
    expect(counterIndex).toBeLessThan(instanceIndex);
    expect(instanceIndex).toBeLessThan(auditIndex);
    expect(auditIndex).toBeLessThan(outboxIndex);
  });

  it("TC-ALERT-STORE-10：计数写回规则行，带 `tenant_id` 与规则 id", async () => {
    const { fake, store } = makeStore();
    await store.commit(CTX, makeCommit({ strike_count: 2, recovery_count: 1 }));
    const query = findQuery(fake.queries, "UPDATE alert_rules");
    expect(query?.params).toEqual([TENANT_ID, RULE_ID, 2, 1]);
  });

  it("TC-ALERT-STORE-11：新建实例时 `notify_state` 落 `pending`（R-33）", async () => {
    const { fake, store } = makeStore();
    await store.commit(CTX, makeCommit({ notify_channels: ["console", "webhook"] }));
    const query = findQuery(fake.queries, "INSERT INTO alerts");
    const notifyState = JSON.parse(String(query?.params[13])) as Record<string, unknown>;
    expect(Object.keys(notifyState)).toEqual(["console", "webhook"]);
    expect(notifyState["console"]).toMatchObject({ state: "pending", attempts: 0 });
  });

  it("TC-ALERT-STORE-12：审计动作是 `alert.trigger`，主体是 `system`", async () => {
    const { fake, store } = makeStore();
    await store.commit(CTX, makeCommit({ transition: "firing" }));
    const query = findQuery(fake.queries, "INSERT INTO audit_events");
    expect(query?.params[4]).toBe("system");
    expect(query?.params[5]).toBe("alert.trigger");
    expect(query?.params[6]).toBe("alert");
    expect(query?.params[7]).toBe(ALERT_ID);
  });

  it("TC-ALERT-STORE-13：审计 `detail` 的键集合与文档 §6 的 `alert.*` **完全一致**", async () => {
    const { fake, store } = makeStore();
    await store.commit(CTX, makeCommit());
    const query = findQuery(fake.queries, "INSERT INTO audit_events");
    const detail = JSON.parse(String(query?.params[8])) as Record<string, unknown>;
    expect(Object.keys(detail).sort()).toEqual([
      "metric",
      "metric_value",
      "rule_id",
      "severity",
      "threshold",
    ]);
  });

  it("TC-ALERT-STORE-14：恢复时审计动作是 `alert.resolve`", async () => {
    const { fake, store } = makeStore();
    await store.commit(
      CTX,
      makeCommit({ action: "resolve", transition: "resolved", instance_id: ALERT_ID }),
    );
    const query = findQuery(fake.queries, "INSERT INTO audit_events");
    expect(query?.params[5]).toBe("alert.resolve");
  });

  it("TC-ALERT-STORE-15：outbox 事件的 `dedupe_key` 按 ADR-0010 的四段拼接", async () => {
    const { fake, store } = makeStore();
    await store.commit(CTX, makeCommit({ transition: "firing" }));
    const query = findQuery(fake.queries, "INSERT INTO event_outbox");
    expect(query?.params[3]).toBe("alert.triggered");
    expect(query?.params[7]).toBe(`alert.triggered:alert:${ALERT_ID}:firing`);
  });

  it("TC-ALERT-STORE-16：恢复事件的类型与去重键跟着变", async () => {
    const { fake, store } = makeStore();
    await store.commit(
      CTX,
      makeCommit({ action: "resolve", transition: "resolved", instance_id: ALERT_ID }),
    );
    const query = findQuery(fake.queries, "INSERT INTO event_outbox");
    expect(query?.params[3]).toBe("alert.resolved");
    expect(query?.params[7]).toBe(`alert.resolved:alert:${ALERT_ID}:resolved`);
  });

  it("TC-ALERT-STORE-17：引擎**只写 outbox**，不直发 broker（ES-74）", async () => {
    const { fake, store } = makeStore();
    await store.commit(CTX, makeCommit());
    const query = findQuery(fake.queries, "INSERT INTO event_outbox");
    expect(query?.params[8]).toBeUndefined();
    expect(query?.sql).toContain("status");
    expect(query?.sql).toContain("'pending'");
  });

  it("TC-ALERT-STORE-18：动作是 `none` 时只更新计数，**不写**实例 / 审计 / outbox", async () => {
    const { fake, store } = makeStore();
    await store.commit(CTX, makeCommit({ action: "none", transition: undefined, strike_count: 1 }));
    expect(findQuery(fake.queries, "UPDATE alert_rules")).toBeDefined();
    expect(findQuery(fake.queries, "INSERT INTO alerts")).toBeUndefined();
    expect(findQuery(fake.queries, "INSERT INTO audit_events")).toBeUndefined();
    expect(findQuery(fake.queries, "INSERT INTO event_outbox")).toBeUndefined();
  });
});

describe("实例状态迁移", () => {
  it("TC-ALERT-STORE-19：`retrigger`（`acked → firing`）**清掉** ack（R-18）", async () => {
    const { fake, store } = makeStore();
    await store.commit(
      CTX,
      makeCommit({ action: "retrigger", transition: "refiring", instance_id: ALERT_ID }),
    );
    const query = findQuery(fake.queries, "UPDATE alerts");
    expect(query?.params[7]).toBe(true);
  });

  it("TC-ALERT-STORE-20：`update` **不动**别人的 ack（R-48）", async () => {
    const { fake, store } = makeStore();
    await store.commit(
      CTX,
      makeCommit({ action: "update", transition: undefined, instance_id: ALERT_ID }),
    );
    const query = findQuery(fake.queries, "UPDATE alerts");
    expect(query?.params[7]).toBe(false);
    expect(query?.params[5]).toBeNull();
  });

  it("TC-ALERT-STORE-21：`resolve` 把状态置为 `resolved` 并写入恢复时刻", async () => {
    const { fake, store } = makeStore();
    await store.commit(
      CTX,
      makeCommit({
        action: "resolve",
        transition: "resolved",
        instance_id: ALERT_ID,
        resolved_at: "2026-12-20T08:10:00.000Z",
      }),
    );
    const query = findQuery(fake.queries, "UPDATE alerts");
    expect(query?.params[5]).toBe("resolved");
    expect(query?.params[6]).toBe("2026-12-20T08:10:00.000Z");
  });

  it("TC-ALERT-STORE-22：改写实例时缺 `instance_id` → 抛错（不静默改错行）", async () => {
    const { store } = makeStore();
    await expect(
      store.commit(CTX, makeCommit({ action: "update", instance_id: undefined })),
    ).rejects.toThrow("改写实例时缺少 instance_id");
  });
});

describe("回写投递结果", () => {
  it("TC-ALERT-STORE-23：投递结果**合并**进 `notify_state`", async () => {
    const { fake, store } = makeStore();
    await store.recordNotificationResults(CTX, ALERT_ID, [
      {
        channel: "console",
        state: "sent",
        attempts: 1,
        last_error: null,
        sent_at: "2026-12-20T08:00:00.000Z",
      },
      { channel: "webhook", state: "failed", attempts: 3, last_error: "HTTP 500", sent_at: null },
    ]);
    const query = findQuery(fake.queries, "notify_state = notify_state ||");
    expect(query?.params?.[0]).toBe(TENANT_ID);
    expect(query?.params?.[1]).toBe(ALERT_ID);
    const patch = JSON.parse(String(query?.params?.[2])) as Record<string, unknown>;
    expect(patch["console"]).toMatchObject({ state: "sent", attempts: 1 });
    expect(patch["webhook"]).toMatchObject({ state: "failed", attempts: 3 });
  });

  it("TC-ALERT-STORE-24：没有投递结果 → **不**发 SQL", async () => {
    const { fake, store } = makeStore();
    await store.recordNotificationResults(CTX, ALERT_ID, []);
    expect(findQuery(fake.queries, "notify_state = notify_state ||")).toBeUndefined();
  });

  it("TC-ALERT-STORE-25：回写走**带租户上下文的事务**", async () => {
    const { fake, store } = makeStore();
    await store.recordNotificationResults(CTX, ALERT_ID, [
      { channel: "console", state: "sent", attempts: 1, last_error: null, sent_at: null },
    ]);
    expect(findQuery(fake.queries, "set_config('app.tenant_id'")?.params).toEqual([TENANT_ID]);
  });
});

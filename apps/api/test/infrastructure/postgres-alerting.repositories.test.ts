/**
 * 告警读写的 PostgreSQL 仓储 —— SQL 纪律与分支逻辑。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id` 条件；
 *   - ES-54：禁止 `SELECT *`；
 *   - C-10：租户边界来自 `ctx`，不取自入参；
 *   - AI-02 / R-25：ack 的归属反查**按 tenant_id 收口**（反查阶段没有项目上下文），
 *     查不到返回 `null`（= 404）；
 *   - R-22：`resolved` 是终态——ack 的 UPDATE **不得**改写已终结的实例；
 *   - R-23：ack 在数据库层也是幂等的（`COALESCE` 保留首个确认人）；
 *   - 分页占位符与参数一一对应（`$1..$n` 连续，由 `FakePool` 强制校验）。
 *
 * 用例编号：TC-ALERT-REPO-1 ~ TC-ALERT-REPO-24。
 *
 * ## 为什么不连真库
 *
 * SQL 的**可执行性**由 `docs/data/ddl-smoke-test.sql`（M0-8 门禁）在真
 * PostgreSQL 16 上验证；这里负责的是"**这条 SQL 问对了没有**"。
 */

import type { Pool } from "pg";

import {
  PostgresAlertRepository,
  PostgresAlertScopeResolver,
} from "../../src/infrastructure/alerting/postgres-alert.repository";
import {
  PostgresAlertRuleRepository,
  PostgresAlertTargetResolver,
} from "../../src/infrastructure/alerting/postgres-alert-rule.repository";
import { FakePool, FIXTURE, requestContext, setConfigCalls } from "../support/fakes";

const CTX = requestContext();
const RULE_ID = "alr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const ALERT_ID = "alt_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/** 一行 `alert_rules` 的数据库形状。 */
function ruleRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: RULE_ID,
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    name: "高错误率",
    target_type: "project",
    target_id: null,
    metric: "error_rate",
    operator: "gt",
    threshold: "0.05",
    window_sec: 300,
    severity: "warning",
    channels: ["console"],
    expr: "sum(rate(...))",
    enabled: true,
    created_by: FIXTURE.subject,
    created_at: new Date("2026-12-19T08:00:00.000Z"),
    updated_at: new Date("2026-12-19T08:00:00.000Z"),
    ...overrides,
  };
}

/** 一行 `alerts` 的数据库形状。 */
function alertRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ALERT_ID,
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    rule_id: RULE_ID,
    target_type: "project",
    target_id: null,
    severity: "warning",
    status: "firing",
    message: "错误率 0.09 超过阈值 0.05",
    metric_value: "0.09",
    started_at: new Date("2026-12-19T08:00:00.000Z"),
    resolved_at: null,
    ack_by: null,
    ack_at: null,
    created_at: new Date("2026-12-19T08:00:00.000Z"),
    ...overrides,
  };
}

describe("TC-ALERT-REPO-1 告警规则仓储", () => {
  it("列表 SQL 带 tenant_id + project_id 条件，且不是 SELECT *", async () => {
    const pool = new FakePool();
    const repository = new PostgresAlertRuleRepository(asPool(pool));

    await repository.list(CTX, 1, 20);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("project_id = $2");
    expect(sql).not.toContain("SELECT *");
  });

  it("列表按创建时间倒序，且带 offset 分页", async () => {
    const pool = new FakePool();
    const repository = new PostgresAlertRuleRepository(asPool(pool));

    await repository.list(CTX, 3, 10);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("ORDER BY created_at DESC");
    expect(sql).toContain("LIMIT $3 OFFSET $4");
    expect(pool.businessQueries()[0]?.params).toEqual([
      FIXTURE.tenant_id,
      FIXTURE.project_id,
      10,
      20,
    ]);
  });

  it("列表返回总条数与行（NUMERIC 阈值转成 number）", async () => {
    const pool = new FakePool([
      { contains: "count(*)", rows: [{ total: "2" }] },
      { contains: "FROM alert_rules", rows: [ruleRow()] },
    ]);
    const repository = new PostgresAlertRuleRepository(asPool(pool));

    const page = await repository.list(CTX, 1, 20);

    expect(page.total).toBe(2);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.id).toBe(RULE_ID);
    expect(page.items[0]?.threshold).toBe(0.05);
    expect(page.items[0]?.channels).toEqual(["console"]);
    expect(page.items[0]?.target_id).toBeUndefined();
  });

  it("单条查询带 tenant_id + project_id + id", async () => {
    const pool = new FakePool();
    const repository = new PostgresAlertRuleRepository(asPool(pool));

    await repository.find(CTX, RULE_ID);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("project_id = $2");
    expect(sql).toContain("id = $3");
  });

  it("单条查不到时返回 null", async () => {
    const pool = new FakePool([{ contains: "FROM alert_rules", rows: [] }]);
    const repository = new PostgresAlertRuleRepository(asPool(pool));

    expect(await repository.find(CTX, RULE_ID)).toBeNull();
  });

  it("插入的列数与参数数一一对应，且渠道序列化成 JSONB", async () => {
    const pool = new FakePool();
    const repository = new PostgresAlertRuleRepository(asPool(pool));

    await repository.insert(CTX, {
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
      channels: ["console", "email"],
      expr: "sum(rate(...))",
      enabled: true,
      created_by: FIXTURE.subject,
      created_at: "2026-12-19T08:00:00.000Z",
      updated_at: "2026-12-19T08:00:00.000Z",
    });

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("INSERT INTO alert_rules");
    expect(sql).toContain("::jsonb");
    expect(pool.businessQueries()[0]?.params).toContain('["console","email"]');
  });

  it("更新用 RETURNING，命中时返回新行", async () => {
    const pool = new FakePool([
      { contains: "UPDATE alert_rules", rows: [ruleRow({ threshold: "0.1" })] },
    ]);
    const repository = new PostgresAlertRuleRepository(asPool(pool));

    const saved = await repository.update(CTX, RULE_ID, {
      id: RULE_ID,
      tenant_id: FIXTURE.tenant_id,
      project_id: FIXTURE.project_id,
      name: "高错误率",
      target_type: "project",
      target_id: undefined,
      metric: "error_rate",
      operator: "gt",
      threshold: 0.1,
      window_sec: 300,
      severity: "warning",
      channels: ["console"],
      expr: "sum(rate(...))",
      enabled: true,
      created_by: FIXTURE.subject,
      created_at: "2026-12-19T08:00:00.000Z",
      updated_at: "2026-12-19T09:00:00.000Z",
    });

    expect(saved).not.toBeNull();
    expect(saved?.threshold).toBe(0.1);
    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("RETURNING");
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("project_id = $2");
  });

  it("更新未命中时返回 null（不是「更新了 0 行却当成成功」）", async () => {
    const pool = new FakePool([{ contains: "UPDATE alert_rules", rows: [] }]);
    const repository = new PostgresAlertRuleRepository(asPool(pool));

    const saved = await repository.update(CTX, RULE_ID, {
      id: RULE_ID,
      tenant_id: FIXTURE.tenant_id,
      project_id: FIXTURE.project_id,
      name: "高错误率",
      target_type: "project",
      target_id: undefined,
      metric: "error_rate",
      operator: "gt",
      threshold: 0.1,
      window_sec: 300,
      severity: "warning",
      channels: [],
      expr: "sum(rate(...))",
      enabled: true,
      created_by: FIXTURE.subject,
      created_at: "2026-12-19T08:00:00.000Z",
      updated_at: "2026-12-19T09:00:00.000Z",
    });

    expect(saved).toBeNull();
  });

  it("删除带 tenant_id + project_id 条件，未命中返回 null", async () => {
    const pool = new FakePool([{ contains: "DELETE FROM alert_rules", rows: [] }]);
    const repository = new PostgresAlertRuleRepository(asPool(pool));

    expect(await repository.delete(CTX, RULE_ID)).toBeNull();
    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("project_id = $2");
  });

  it("级联计数按 tenant_id + project_id + rule_id 收口", async () => {
    const pool = new FakePool([{ contains: "count(*)", rows: [{ total: "3" }] }]);
    const repository = new PostgresAlertRuleRepository(asPool(pool));

    expect(await repository.countAlerts(CTX, RULE_ID)).toBe(3);
    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("project_id = $2");
    expect(sql).toContain("rule_id = $3");
  });

  it("事务里设了租户上下文（FORCE ROW LEVEL SECURITY 下必需）", async () => {
    const pool = new FakePool();
    const repository = new PostgresAlertRuleRepository(asPool(pool));

    await repository.list(CTX, 1, 20);

    const configs = setConfigCalls(pool);
    expect(configs.find((config) => config.name === "app.tenant_id")?.value).toBe(
      FIXTURE.tenant_id,
    );
  });
});

describe("TC-ALERT-REPO-2 告警目标存在性", () => {
  it("`agent` 目标按本项目的部署判定（租户 + 项目 + agent）", async () => {
    const pool = new FakePool([{ contains: "FROM agent_deployments", rows: [{ exists: true }] }]);
    const resolver = new PostgresAlertTargetResolver(asPool(pool));

    expect(await resolver.exists(CTX, "agent", FIXTURE.agent_id)).toBe(true);
    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("project_id = $2");
    expect(sql).toContain("agent_id = $3");
  });

  it("`deployment` 目标按部署 id 判定", async () => {
    const pool = new FakePool([{ contains: "FROM agent_deployments", rows: [{ exists: true }] }]);
    const resolver = new PostgresAlertTargetResolver(asPool(pool));

    expect(await resolver.exists(CTX, "deployment", FIXTURE.deployment_id)).toBe(true);
    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("id = $3");
  });

  it("目标不存在时返回 false", async () => {
    const pool = new FakePool([{ contains: "FROM agent_deployments", rows: [{ exists: false }] }]);
    const resolver = new PostgresAlertTargetResolver(asPool(pool));

    expect(await resolver.exists(CTX, "agent", FIXTURE.agent_id)).toBe(false);
  });

  it("`project` 目标恒存在（作用域就是本项目），不查库", async () => {
    const pool = new FakePool();
    const resolver = new PostgresAlertTargetResolver(asPool(pool));

    expect(await resolver.exists(CTX, "project", CTX.project_id)).toBe(true);
    expect(pool.businessQueries()).toHaveLength(0);
  });
});

describe("TC-ALERT-REPO-3 告警实例仓储", () => {
  it("列表 SQL 带 tenant_id + project_id 条件，且不是 SELECT *", async () => {
    const pool = new FakePool();
    const repository = new PostgresAlertRepository(asPool(pool));

    await repository.list(CTX, {}, 1, 20);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("project_id = $2");
    expect(sql).not.toContain("SELECT *");
  });

  it("过滤条件落到 SQL 上", async () => {
    const pool = new FakePool();
    const repository = new PostgresAlertRepository(asPool(pool));

    await repository.list(
      CTX,
      { status: "firing", severity: "critical", target_id: FIXTURE.agent_id },
      1,
      20,
    );

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("status = $");
    expect(sql).toContain("severity = $");
    expect(sql).toContain("target_id = $");
  });

  it("没有过滤条件时 SQL 里不出现空的 AND", async () => {
    const pool = new FakePool();
    const repository = new PostgresAlertRepository(asPool(pool));

    await repository.list(CTX, {}, 1, 20);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).not.toMatch(/AND\s+AND/);
  });

  it("列表返回总条数与行，可空列落 undefined", async () => {
    const pool = new FakePool([
      { contains: "count(*)", rows: [{ total: "1" }] },
      { contains: "FROM alerts", rows: [alertRow()] },
    ]);
    const repository = new PostgresAlertRepository(asPool(pool));

    const page = await repository.list(CTX, {}, 1, 20);

    expect(page.total).toBe(1);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.id).toBe(ALERT_ID);
    expect(page.items[0]?.metric_value).toBe(0.09);
    expect(page.items[0]?.target_id).toBeUndefined();
    expect(page.items[0]?.ack_by).toBeUndefined();
    expect(page.items[0]?.resolved_at).toBeUndefined();
  });

  it("单条查询带 tenant_id + project_id + id", async () => {
    const pool = new FakePool();
    const repository = new PostgresAlertRepository(asPool(pool));

    await repository.find(CTX, ALERT_ID);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("project_id = $2");
    expect(sql).toContain("id = $3");
  });

  it("ack 的 UPDATE 排除已终结实例（R-22），并用 COALESCE 保留首个确认人（R-23）", async () => {
    const pool = new FakePool([
      { contains: "UPDATE alerts", rows: [alertRow({ status: "acked" })] },
    ]);
    const repository = new PostgresAlertRepository(asPool(pool));

    const acked = await repository.ack(CTX, ALERT_ID, FIXTURE.subject, "2026-12-19T09:00:00.000Z");

    expect(acked?.status).toBe("acked");
    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("status <> 'resolved'");
    expect(sql).toContain("COALESCE(ack_by");
    expect(sql).toContain("COALESCE(ack_at");
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("project_id = $2");
  });

  it("ack 未命中时返回 null", async () => {
    const pool = new FakePool([{ contains: "UPDATE alerts", rows: [] }]);
    const repository = new PostgresAlertRepository(asPool(pool));

    expect(
      await repository.ack(CTX, ALERT_ID, FIXTURE.subject, "2026-12-19T09:00:00.000Z"),
    ).toBeNull();
  });
});

describe("TC-ALERT-REPO-4 告警归属反查", () => {
  it("按 tenant_id + id 反查（反查阶段没有项目上下文）", async () => {
    const pool = new FakePool([
      {
        contains: "FROM alerts",
        rows: [{ id: ALERT_ID, project_id: FIXTURE.project_id, tenant_id: FIXTURE.tenant_id }],
      },
    ]);
    const resolver = new PostgresAlertScopeResolver(asPool(pool));

    const scope = await resolver.resolveScope(CTX, ALERT_ID);

    expect(scope).toEqual({
      alert_id: ALERT_ID,
      project_id: FIXTURE.project_id,
      tenant_id: FIXTURE.tenant_id,
    });
    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("id = $2");
    expect(sql).not.toContain("project_id = $");
  });

  it("查不到时返回 null（= 404，不是 403）", async () => {
    const pool = new FakePool([{ contains: "FROM alerts", rows: [] }]);
    const resolver = new PostgresAlertScopeResolver(asPool(pool));

    expect(await resolver.resolveScope(CTX, ALERT_ID)).toBeNull();
  });
});

/**
 * 审计事件读侧的 PostgreSQL 仓储 —— SQL 纪律与分支逻辑。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id` 条件；
 *   - ES-54：禁止 `SELECT *`；
 *   - C-10：租户边界来自 `ctx`，不取自入参；
 *   - 分页占位符与参数一一对应（`$1..$n` 连续）。
 *
 * 用例编号：TC-OBS-REPO-3。
 *
 * ## 为什么不连真库
 *
 * SQL 的**可执行性**由 `docs/data/ddl-smoke-test.sql`（M0-8 门禁）在真
 * PostgreSQL 16 上验证；这里负责的是"**这条 SQL 问对了没有**"。
 */

import type { Pool } from "pg";

import { PostgresAuditEventQueryRepository } from "../../src/infrastructure/observability/postgres-audit-event.repository";
import { FakePool, FIXTURE, requestContext, setConfigCalls } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/** 一条 `audit_events` 行的数据库形状。 */
function auditRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "aud_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    actor_id: FIXTURE.subject,
    actor_type: "user",
    action: "agent.register",
    resource_type: "agent",
    resource_id: FIXTURE.agent_id,
    trace_id: null,
    ip: "127.0.0.1",
    user_agent: null,
    detail: { status: "active" },
    created_at: new Date("2026-12-19T08:00:00.000Z"),
    ...overrides,
  };
}

describe("TC-OBS-REPO-3 审计事件列表", () => {
  it("SQL 带 tenant_id + project_id 条件，且不是 SELECT *", async () => {
    const pool = new FakePool();
    const repository = new PostgresAuditEventQueryRepository(asPool(pool));

    await repository.list(CTX, {}, 1, 20);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("project_id = $2");
    expect(sql).not.toContain("SELECT *");
  });

  it("过滤条件落到 SQL 上", async () => {
    const pool = new FakePool();
    const repository = new PostgresAuditEventQueryRepository(asPool(pool));

    await repository.list(
      CTX,
      {
        action: "agent.register",
        actor_id: FIXTURE.subject,
        resource_type: "agent",
        resource_id: FIXTURE.agent_id,
        range_start: "2026-12-19T00:00:00.000Z",
        range_end: "2026-12-19T23:59:59.000Z",
      },
      1,
      20,
    );

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("action = $");
    expect(sql).toContain("actor_id = $");
    expect(sql).toContain("resource_type = $");
    expect(sql).toContain("resource_id = $");
    expect(sql).toContain("created_at >=");
    expect(sql).toContain("created_at <=");
  });

  it("返回总条数与行，project_id 为 NULL 的租户级事件原样映射", async () => {
    const pool = new FakePool([
      { contains: "count(*)", rows: [{ total: "1" }] },
      {
        contains: "FROM audit_events",
        rows: [auditRow({ project_id: null, resource_id: null, trace_id: null })],
      },
    ]);
    const repository = new PostgresAuditEventQueryRepository(asPool(pool));

    const page = await repository.list(CTX, {}, 1, 20);

    expect(page.total).toBe(1);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.action).toBe("agent.register");
    expect(page.items[0]?.project_id).toBeUndefined();
    expect(page.items[0]?.resource_id).toBeUndefined();
    expect(page.items[0]?.detail).toEqual({ status: "active" });
    expect(page.items[0]?.created_at).toBe("2026-12-19T08:00:00.000Z");
  });

  it("事务里设了租户上下文", async () => {
    const pool = new FakePool();
    const repository = new PostgresAuditEventQueryRepository(asPool(pool));

    await repository.list(CTX, {}, 1, 20);

    const configs = setConfigCalls(pool);
    expect(configs.find((config) => config.name === "app.tenant_id")?.value).toBe(
      FIXTURE.tenant_id,
    );
  });
});

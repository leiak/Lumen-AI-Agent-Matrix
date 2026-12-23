/**
 * 观测读侧的 PostgreSQL 仓储 —— SQL 纪律与分支逻辑。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id` 条件；
 *   - ES-54：禁止 `SELECT *`；
 *   - C-10：租户边界来自 `ctx`，不取自入参；
 *   - RP-06 / C-45：`invoker` 的数据范围过滤**必须**落到 `WHERE caller_id = …`；
 *   - AI-02：调用链反查**按 tenant_id 收口**，查不到返回 `null`（= 404）；
 *   - 分页占位符与参数一一对应（`$1..$n` 连续）。
 *
 * 用例编号：TC-OBS-REPO-1 ~ TC-OBS-REPO-10。
 *
 * ## 为什么不连真库
 *
 * SQL 的**可执行性**由 `docs/data/ddl-smoke-test.sql`（M0-8 门禁）在真
 * PostgreSQL 16 上验证；这里负责的是"**这条 SQL 问对了没有**"。
 */

import type { Pool } from "pg";

import { PostgresAuditEventQueryRepository } from "../../src/infrastructure/observability/postgres-audit-event.repository";
import {
  PostgresCallRecordRepository,
  PostgresCallTraceScopeResolver,
} from "../../src/infrastructure/runtime/postgres-call-record.repository";
import { FakePool, FIXTURE, requestContext, setConfigCalls } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/** 一条 `call_records` 行的数据库形状。 */
function callRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    tenant_id: FIXTURE.tenant_id,
    trace_id: CTX.trace_id,
    request_id: CTX.request_id,
    project_id: FIXTURE.project_id,
    environment_id: FIXTURE.environment_id,
    deployment_id: FIXTURE.deployment_id,
    agent_id: FIXTURE.agent_id,
    version_id: FIXTURE.version_id,
    capability: "review",
    caller_id: FIXTURE.subject,
    call_kind: "invoke",
    result: "success",
    biz_code: null,
    http_status: 200,
    duration_ms: 31,
    hit_weight: 100,
    input_size: 12,
    output_size: 34,
    error_message: null,
    started_at: new Date("2026-12-19T08:00:00.000Z"),
    finished_at: new Date("2026-12-19T08:00:00.031Z"),
    meta: { instance_id: FIXTURE.instance_id },
    ...overrides,
  };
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

describe("TC-OBS-REPO-1 调用流水列表", () => {
  it("SQL 带 tenant_id + project_id 条件，且不是 SELECT *", async () => {
    const pool = new FakePool();
    const repository = new PostgresCallRecordRepository(asPool(pool));

    await repository.list(CTX, {}, 1, 20);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("project_id = $2");
    expect(sql).not.toContain("SELECT *");
  });

  it("事务里设了租户上下文（FORCE ROW LEVEL SECURITY 下必需）", async () => {
    const pool = new FakePool();
    const repository = new PostgresCallRecordRepository(asPool(pool));

    await repository.list(CTX, {}, 1, 20);

    const configs = setConfigCalls(pool);
    expect(configs.find((config) => config.name === "app.tenant_id")?.value).toBe(
      FIXTURE.tenant_id,
    );
  });

  it("caller_id 过滤落到 WHERE（RP-06 的数据范围边界）", async () => {
    const pool = new FakePool();
    const repository = new PostgresCallRecordRepository(asPool(pool));

    await repository.list(CTX, { caller_id: FIXTURE.subject }, 1, 20);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("caller_id = $");
    expect(pool.businessQueries()[0]?.params).toContain(FIXTURE.subject);
  });

  it("各过滤条件都落到 SQL 上", async () => {
    const pool = new FakePool();
    const repository = new PostgresCallRecordRepository(asPool(pool));

    await repository.list(
      CTX,
      {
        agent_id: FIXTURE.agent_id,
        capability: "review",
        result: "success",
        call_kind: "invoke",
        range_start: "2026-12-19T00:00:00.000Z",
        range_end: "2026-12-19T23:59:59.000Z",
      },
      1,
      20,
    );

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("agent_id = $");
    expect(sql).toContain("capability = $");
    expect(sql).toContain("result = $");
    expect(sql).toContain("call_kind = $");
    expect(sql).toContain("started_at >=");
    expect(sql).toContain("started_at <=");
  });

  it("没有过滤条件时 SQL 里不出现空的 AND", async () => {
    const pool = new FakePool();
    const repository = new PostgresCallRecordRepository(asPool(pool));

    await repository.list(CTX, {}, 1, 20);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).not.toContain("AND  AND");
    expect(sql).not.toMatch(/AND\s+AND/);
  });

  it("返回总条数与行", async () => {
    const pool = new FakePool([
      { contains: "count(*)", rows: [{ total: "2" }] },
      { contains: "FROM call_records", rows: [callRow()] },
    ]);
    const repository = new PostgresCallRecordRepository(asPool(pool));

    const page = await repository.list(CTX, {}, 1, 20);

    expect(page.total).toBe(2);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.call_id).toBe("call_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
    expect(page.items[0]?.result).toBe("success");
    expect(page.items[0]?.started_at).toBe("2026-12-19T08:00:00.000Z");
  });

  it("可空列落 undefined 而不是 null", async () => {
    const pool = new FakePool([
      { contains: "count(*)", rows: [{ total: "1" }] },
      {
        contains: "FROM call_records",
        rows: [callRow({ biz_code: null, http_status: null, error_message: null })],
      },
    ]);
    const repository = new PostgresCallRecordRepository(asPool(pool));

    const page = await repository.list(CTX, {}, 1, 20);

    expect(page.items[0]?.biz_code).toBeUndefined();
    expect(page.items[0]?.http_status).toBeUndefined();
    expect(page.items[0]?.error_message).toBeUndefined();
  });
});

describe("TC-OBS-REPO-2 调用链", () => {
  it("按 trace_id 查，带 tenant_id 条件，按开始时间升序", async () => {
    const pool = new FakePool([{ contains: "FROM call_records", rows: [callRow()] }]);
    const repository = new PostgresCallRecordRepository(asPool(pool));

    const rows = await repository.listByTraceId(CTX, CTX.trace_id);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("trace_id = $2");
    expect(sql).toContain("ORDER BY");
    expect(sql).toContain("started_at ASC");
    expect(rows).toHaveLength(1);
  });

  it("归属反查按 tenant_id 收口，查不到返回 null", async () => {
    const pool = new FakePool([{ contains: "FROM call_records", rows: [] }]);
    const resolver = new PostgresCallTraceScopeResolver(asPool(pool));

    const scope = await resolver.resolveScope(CTX, CTX.trace_id);

    expect(scope).toBeNull();
    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("trace_id = $2");
  });

  it("归属反查命中时返回归属项目", async () => {
    const pool = new FakePool([
      {
        contains: "FROM call_records",
        rows: [{ id: "call_x", project_id: FIXTURE.project_id, tenant_id: FIXTURE.tenant_id }],
      },
    ]);
    const resolver = new PostgresCallTraceScopeResolver(asPool(pool));

    const scope = await resolver.resolveScope(CTX, CTX.trace_id);

    expect(scope).toEqual({
      trace_id: CTX.trace_id,
      project_id: FIXTURE.project_id,
      tenant_id: FIXTURE.tenant_id,
    });
  });
});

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

/**
 * 实时事件仓储（PostgreSQL）—— **SQL 纪律**。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id`；跨表 JOIN 的**两侧**都带；
 *   - ES-54：禁止 `SELECT *`；
 *   - ES-86 / ES-92：不写本地行映射器（行 → 领域对象的转换集中在仓储里，
 *     且不引入第二套"手写 SELECT 列 ↔ 字段"的映射）；
 *   - ADR-0010 决策 1 / 10：事件写、审计写在**同一个事务**里；
 *   - `docs/platform/audit-events.md` **A-03**（审计与业务写同事务）、
 *     **A-16**（详情里不落原始载荷）、**A-27**（幂等键四段格式）、
 *     **A-28**（唯一索引冲突 = 幂等成功，且不写第二条审计行）；
 *   - `docs/contracts/api-index.md` **AI-36**（项目范围是**两支**）：
 *     `project_id = :pid`，**加上** `project_id IS NULL` 且聚合根是
 *     **部署在本项目**的智能体的事件。
 *
 * ## 为什么不连真库
 *
 * SQL 的**可执行性**由 `docs/data/ddl-smoke-test.sql`（M0-8 门禁）在真
 * PostgreSQL 16 上验证；这里负责的是"**这条 SQL 问对了没有**"——
 * 尤其是"租户条件漏没漏""幂等命中时会不会写出第二条审计行"
 * "项目范围的两支条件漏没漏其中一支"。
 *
 * ## 最要紧的两条
 *
 * ① **幂等命中不写第二条审计行**：靠的是 `ON CONFLICT (dedupe_key) DO NOTHING`
 *    ——冲突时 INSERT 影响 0 行，代码就走"读回既有行"的分支，**根本不会**执行
 *    审计 INSERT。这条要是漏了，一次智能体重试就会在审计表里留下两行。
 * ② **冲突了却读不回既有行**必须**响亮地失败**：那说明要么被 RLS 挡住
 *    （跨租户撞键），要么那一行在另一个事务里被并发删了——两种都不是"幂等成功"。
 *
 * 用例编号：TC-EVENT-REPO-1 ~ TC-EVENT-REPO-14。
 */

import type { Pool } from "pg";

import { PostgresEventRepository } from "../../src/infrastructure/events/postgres-event.repository";
import type { AgentEventWrite } from "../../src/application/events/event.repository";
import { FakePool, FIXTURE, requestContext, setConfigCalls } from "../support/fakes";

const CTX = requestContext();
/** B 类路径的上下文：`project_id` 恒为空串（AI-24）。 */
const AGENT_CTX = requestContext({ project_id: "" });

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/** 一次上报的写入载荷。 */
function write(overrides: Partial<AgentEventWrite> = {}): AgentEventWrite {
  return {
    event_type: "agent.online",
    aggregate_type: "agent",
    aggregate_id: FIXTURE.agent_id,
    payload: { source: "agent", agent_id: FIXTURE.agent_id, data: { reason: "boot" } },
    occurred_at: "2026-12-27T00:00:00.000Z",
    dedupe_key: "agent.online:agent:agt_x:rep:0123456789abcdef0123456789abcdef",
    ...overrides,
  };
}

/** 审计载荷。 */
const AUDIT = {
  action: "agent.event_report",
  resource_type: "agent",
  resource_id: FIXTURE.agent_id,
  detail: { agent_id: FIXTURE.agent_id, event_type: "agent.online" },
};

/**
 * 一个"写入成功"的假连接池：事件 INSERT 返回一行。
 *
 * 少了这一行，INSERT 会返回 0 行——那在仓储眼里就是**幂等命中**，
 * 于是走"读回既有行"的分支，后面的断言测的就不是想测的那条路径了。
 */
function poolWithInsert(): FakePool {
  return new FakePool([
    {
      contains: "INSERT INTO event_outbox",
      rows: [{ id: "evt_new", created_at: new Date("2026-12-27T00:00:01.000Z"), payload: {} }],
    },
    {
      contains: "SELECT now()",
      rows: [{ ts: new Date("2026-12-27T00:00:00.000Z") }],
    },
  ]);
}

describe("实时事件仓储的租户与列纪律", () => {
  it("TC-EVENT-REPO-1 每条 SQL 都带 tenant_id，且不是 SELECT *", async () => {
    const pool = poolWithInsert();
    const repository = new PostgresEventRepository(asPool(pool));

    await repository.appendAgentEvent(AGENT_CTX, write(), AUDIT);
    await repository.listProjectEvents(CTX, { project_id: FIXTURE.project_id, limit: 10 });
    await repository.findEventCursor(CTX, FIXTURE.project_id, "evt_x");
    await repository.currentTimestamp(CTX);

    const queries = pool.businessQueries();
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      // `SELECT now()` 读的是数据库时钟，**不碰任何表**——它没有行可过滤，
      // 所以不带 `tenant_id`（它仍然跑在带租户上下文的事务里）。
      if (query.sql.includes("SELECT now()")) {
        expect(query.sql).not.toContain("SELECT *");
        continue;
      }
      expect(query.sql).toContain("tenant_id");
      expect(query.sql).not.toContain("SELECT *");
    }
  });

  it("TC-EVENT-REPO-2 事务里设了租户上下文", async () => {
    const pool = new FakePool();
    const repository = new PostgresEventRepository(asPool(pool));

    await repository.listProjectEvents(CTX, { project_id: FIXTURE.project_id, limit: 10 });

    const configs = setConfigCalls(pool);
    expect(configs.find((config) => config.name === "app.tenant_id")?.value).toBe(
      FIXTURE.tenant_id,
    );
  });
});

describe("实时事件仓储的写入语义", () => {
  it("TC-EVENT-REPO-3 幂等靠唯一索引：写入是 ON CONFLICT (dedupe_key) DO NOTHING", async () => {
    const pool = poolWithInsert();
    const repository = new PostgresEventRepository(asPool(pool));

    await repository.appendAgentEvent(AGENT_CTX, write(), AUDIT);

    const insert = pool
      .businessQueries()
      .find((query) => query.sql.includes("INSERT INTO event_outbox"));
    expect(insert?.sql).toContain("ON CONFLICT (dedupe_key) DO NOTHING");
    // 幂等键是四段格式（A-27），参数里的分隔符是 `:`。
    expect(insert?.params[7]).toBe(write().dedupe_key);
  });

  it("TC-EVENT-REPO-4 幂等命中（INSERT 影响 0 行）→ 读回既有行并原样回报", async () => {
    const pool = new FakePool([
      // 冲突：INSERT 一行都没返回。
      { contains: "INSERT INTO event_outbox", rows: [] },
      {
        contains: "SELECT id, created_at, payload",
        rows: [
          {
            id: "evt_existing",
            created_at: new Date("2026-12-27T00:00:01.000Z"),
            payload: { occurred_at: "2026-12-26T09:00:00.000Z" },
          },
        ],
      },
    ]);
    const repository = new PostgresEventRepository(asPool(pool));

    const result = await repository.appendAgentEvent(AGENT_CTX, write(), AUDIT);

    expect(result.duplicate).toBe(true);
    expect(result.event_id).toBe("evt_existing");
    // 发生时刻是**既有**那一条的，不是本次提交的时刻。
    expect(result.occurred_at).toBe("2026-12-26T09:00:00.000Z");
  });

  it("TC-EVENT-REPO-5 幂等命中时**不写第二条审计行**", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO event_outbox", rows: [] },
      {
        contains: "SELECT id, created_at, payload",
        rows: [
          {
            id: "evt_existing",
            created_at: new Date("2026-12-27T00:00:01.000Z"),
            payload: {},
          },
        ],
      },
    ]);
    const repository = new PostgresEventRepository(asPool(pool));

    await repository.appendAgentEvent(AGENT_CTX, write(), AUDIT);

    const auditInserts = pool
      .businessQueries()
      .filter((query) => query.sql.includes("INSERT INTO audit_events"));
    expect(auditInserts).toHaveLength(0);
  });

  it("TC-EVENT-REPO-6 冲突了却读不回既有行 → 响亮地失败（不假装幂等成功）", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO event_outbox", rows: [] },
      { contains: "SELECT id, created_at, payload", rows: [] },
    ]);
    const repository = new PostgresEventRepository(asPool(pool));

    await expect(repository.appendAgentEvent(AGENT_CTX, write(), AUDIT)).rejects.toThrow(
      /幂等路径失效/,
    );
  });

  it("TC-EVENT-REPO-7 事件写与审计写在**同一个事务**里，顺序是先事件后审计（A-03）", async () => {
    const pool = new FakePool([
      {
        contains: "INSERT INTO event_outbox",
        rows: [{ id: "evt_new", created_at: new Date("2026-12-27T00:00:01.000Z"), payload: {} }],
      },
    ]);
    const repository = new PostgresEventRepository(asPool(pool));

    await repository.appendAgentEvent(AGENT_CTX, write(), AUDIT);

    const order = pool.recorded.map((query) => query.sql);
    const insertIndex = order.findIndex((sql) => sql.includes("INSERT INTO event_outbox"));
    const auditIndex = order.findIndex((sql) => sql.includes("INSERT INTO audit_events"));
    const beginIndex = order.findIndex((sql) => /^\s*BEGIN/i.test(sql));
    const commitIndex = order.findIndex((sql) => /^\s*COMMIT/i.test(sql));

    expect(beginIndex).toBeGreaterThanOrEqual(0);
    expect(insertIndex).toBeGreaterThan(beginIndex);
    expect(auditIndex).toBeGreaterThan(insertIndex);
    expect(commitIndex).toBeGreaterThan(auditIndex);
  });

  it("TC-EVENT-REPO-8 审计详情被补上 event_id，且**不含**事件载荷（A-16）", async () => {
    const pool = new FakePool([
      {
        contains: "INSERT INTO event_outbox",
        rows: [{ id: "evt_new", created_at: new Date("2026-12-27T00:00:01.000Z"), payload: {} }],
      },
    ]);
    const repository = new PostgresEventRepository(asPool(pool));

    await repository.appendAgentEvent(AGENT_CTX, write(), AUDIT);

    const auditInsert = pool
      .businessQueries()
      .find((query) => query.sql.includes("INSERT INTO audit_events"));
    const detail = JSON.parse(String(auditInsert?.params[9])) as Record<string, unknown>;
    expect(detail["event_id"]).toBe("evt_new");
    expect(detail["agent_id"]).toBe(FIXTURE.agent_id);
    // 事件载荷在 `event_outbox.payload` 里，不进审计详情。
    expect(detail["data"]).toBeUndefined();
    expect(JSON.stringify(detail)).not.toContain("boot");
  });

  it("TC-EVENT-REPO-9 B 类路径落库时 project_id 是 NULL（AI-24）", async () => {
    const pool = new FakePool([
      {
        contains: "INSERT INTO event_outbox",
        rows: [{ id: "evt_new", created_at: new Date("2026-12-27T00:00:01.000Z"), payload: {} }],
      },
    ]);
    const repository = new PostgresEventRepository(asPool(pool));

    await repository.appendAgentEvent(AGENT_CTX, write(), AUDIT);

    const insert = pool
      .businessQueries()
      .find((query) => query.sql.includes("INSERT INTO event_outbox"));
    expect(insert?.params[2]).toBeNull();
  });
});

describe("实时事件仓储的读取语义", () => {
  it("TC-EVENT-REPO-10 项目范围是**两支**：本项目的事件 + 部署在本项目的智能体上报的事件", async () => {
    const pool = new FakePool();
    const repository = new PostgresEventRepository(asPool(pool));

    await repository.listProjectEvents(CTX, { project_id: FIXTURE.project_id, limit: 10 });

    const select = pool
      .businessQueries()
      .find((query) => query.sql.includes("FROM event_outbox e"));
    expect(select?.sql).toContain("e.project_id = $2");
    expect(select?.sql).toContain("e.project_id IS NULL");
    expect(select?.sql).toContain("e.aggregate_type = 'agent'");
    expect(select?.sql).toContain("IN (SELECT agent_id FROM project_agents)");
  });

  it("TC-EVENT-REPO-11 JOIN 的**两侧**都带 tenant_id（ES-56）", async () => {
    const pool = new FakePool();
    const repository = new PostgresEventRepository(asPool(pool));

    await repository.listProjectEvents(CTX, { project_id: FIXTURE.project_id, limit: 10 });

    const select = pool
      .businessQueries()
      .find((query) => query.sql.includes("FROM event_outbox e"));
    // `agent_deployments` 那一侧。
    expect(select?.sql).toMatch(/FROM agent_deployments d[\s\S]*?d\.tenant_id = \$1/);
    // `event_outbox` 那一侧。
    expect(select?.sql).toContain("e.tenant_id = $1");
  });

  it("TC-EVENT-REPO-12 游标翻页用**行式比较**，不是偏移量", async () => {
    const pool = new FakePool();
    const repository = new PostgresEventRepository(asPool(pool));

    await repository.listProjectEvents(CTX, {
      project_id: FIXTURE.project_id,
      after: { event_id: "evt_cursor", created_at: "2026-12-27T00:00:00.000Z" },
      limit: 10,
    });

    const select = pool
      .businessQueries()
      .find((query) => query.sql.includes("FROM event_outbox e"));
    expect(select?.sql).toContain("(e.created_at, e.id) > ($3::timestamptz, $4::text)");
    expect(select?.sql).not.toContain("OFFSET");
  });

  it("TC-EVENT-REPO-13 事件类型过滤用 ANY 展开；缺省是全部 19 种", async () => {
    const pool = new FakePool();
    const repository = new PostgresEventRepository(asPool(pool));

    await repository.listProjectEvents(CTX, { project_id: FIXTURE.project_id, limit: 10 });

    const select = pool
      .businessQueries()
      .find((query) => query.sql.includes("FROM event_outbox e"));
    expect(select?.sql).toContain("e.event_type = ANY($6::text[])");
    const types = select?.params[5] as string[];
    expect(types).toHaveLength(19);
  });

  it("TC-EVENT-REPO-14 游标查询的项目范围判定与列表**完全一致**", async () => {
    const pool = new FakePool();
    const repository = new PostgresEventRepository(asPool(pool));

    await repository.findEventCursor(CTX, FIXTURE.project_id, "evt_x");

    const select = pool.businessQueries().find((query) => query.sql.includes("e.id = $3"));
    expect(select?.sql).toContain("e.tenant_id = $1");
    expect(select?.sql).toContain("e.project_id = $2");
    expect(select?.sql).toContain("e.project_id IS NULL");
    expect(select?.sql).toContain("e.aggregate_type = 'agent'");
    expect(select?.sql).toContain("IN (SELECT agent_id FROM project_agents)");
  });
});

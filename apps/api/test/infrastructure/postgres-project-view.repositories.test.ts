/**
 * 拓扑 / 概览读模型的 PostgreSQL 仓储 —— SQL 纪律。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id` 条件；跨表 JOIN 的**两侧**都带；
 *   - ES-54：禁止 `SELECT *`；
 *   - C-143：概览的调用口径排除 `call_kind='debug'`；在线 / 离线按智能体聚合；
 *   - C-142：拓扑的部署查询过滤掉已删除的部署。
 *
 * 用例编号：TC-PROJVIEW-REPO-1 ~ TC-PROJVIEW-REPO-19。
 *
 * ## 为什么不连真库
 *
 * SQL 的**可执行性**由 `docs/data/ddl-smoke-test.sql`（M0-8 门禁）在真
 * PostgreSQL 16 上验证；这里负责的是"**这条 SQL 问对了没有**"。
 */

import type { Pool } from "pg";

import { PostgresProjectOverviewRepository } from "../../src/infrastructure/observability/postgres-project-overview.repository";
import { PostgresTopologyRepository } from "../../src/infrastructure/observability/postgres-topology.repository";
import { FakePool, FIXTURE, requestContext, setConfigCalls } from "../support/fakes";

const CTX = requestContext();
const WINDOW_START = "2026-12-27T00:00:00.000Z";

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

describe("拓扑仓储的租户与列纪律", () => {
  it("TC-PROJVIEW-REPO-1 每条 SQL 都带 tenant_id，且不是 SELECT *", async () => {
    const pool = new FakePool();
    const repository = new PostgresTopologyRepository(asPool(pool));

    await repository.findProject(CTX, FIXTURE.project_id);
    await repository.listEnvironments(CTX, FIXTURE.project_id);
    await repository.listDeployments(CTX, FIXTURE.project_id);
    await repository.listCapabilities(CTX, [FIXTURE.version_id]);
    await repository.listDependencies(CTX, FIXTURE.project_id);
    await repository.listAgents(CTX, [FIXTURE.agent_id]);

    const queries = pool.businessQueries();
    expect(queries.length).toBe(6);
    for (const query of queries) {
      expect(query.sql).toContain("tenant_id = $1");
      expect(query.sql).not.toContain("SELECT *");
    }
  });

  it("TC-PROJVIEW-REPO-2 事务里设了租户上下文", async () => {
    const pool = new FakePool();
    const repository = new PostgresTopologyRepository(asPool(pool));

    await repository.findProject(CTX, FIXTURE.project_id);

    const configs = setConfigCalls(pool);
    expect(configs.find((config) => config.name === "app.tenant_id")?.value).toBe(
      FIXTURE.tenant_id,
    );
  });

  it("TC-PROJVIEW-REPO-3 JOIN 的两侧都带 tenant_id（ES-56：跨表 JOIN 也要封）", async () => {
    const pool = new FakePool();
    const repository = new PostgresTopologyRepository(asPool(pool));

    await repository.listDeployments(CTX, FIXTURE.project_id);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("a.tenant_id = d.tenant_id");
    expect(sql).toContain("v.tenant_id = d.tenant_id");
  });

  it("TC-PROJVIEW-REPO-4 部署查询排除已删除的部署", async () => {
    const pool = new FakePool();
    const repository = new PostgresTopologyRepository(asPool(pool));

    await repository.listDeployments(CTX, FIXTURE.project_id);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("d.status <> 'deleted'");
    expect(sql).toContain("d.deleted_at IS NULL");
  });

  it("TC-PROJVIEW-REPO-5 环境过滤落到 SQL 上（$3），不给过滤时不带该占位符", async () => {
    const pool = new FakePool();
    const repository = new PostgresTopologyRepository(asPool(pool));

    await repository.listDeployments(CTX, FIXTURE.project_id, FIXTURE.environment_id);

    const filtered = pool.businessQueries()[0]?.sql ?? "";
    expect(filtered).toContain("AND d.environment_id = $3");
    expect(pool.businessQueries()[0]?.params).toEqual([
      FIXTURE.tenant_id,
      FIXTURE.project_id,
      FIXTURE.environment_id,
    ]);

    const plainPool = new FakePool();
    const plain = new PostgresTopologyRepository(asPool(plainPool));
    await plain.listDeployments(CTX, FIXTURE.project_id);

    expect(plainPool.businessQueries()[0]?.sql).not.toContain("$3");
    expect(plainPool.businessQueries()[0]?.params).toHaveLength(2);
  });

  it("TC-PROJVIEW-REPO-6 依赖的 kind / source 归一到闭集（DDL 之外的取值一律回落）", async () => {
    const pool = new FakePool([
      {
        contains: "FROM agent_dependencies ad",
        rows: [
          {
            id: "adp_1",
            source_agent_id: FIXTURE.agent_id,
            source_capability: "review",
            target_agent_id: FIXTURE.agent_id,
            target_capability: null,
            kind: "weird_kind",
            source: "weird_source",
          },
        ],
      },
    ]);
    const repository = new PostgresTopologyRepository(asPool(pool));

    const rows = await repository.listDependencies(CTX, FIXTURE.project_id);

    expect(rows[0]?.kind).toBe("runtime_dep");
    expect(rows[0]?.source).toBe("manifest");
  });
});

describe("概览仓储的统计口径", () => {
  it("TC-PROJVIEW-REPO-7 每条 SQL 都带 tenant_id，且不是 SELECT *", async () => {
    const pool = new FakePool();
    const repository = new PostgresProjectOverviewRepository(asPool(pool));

    await repository.load(CTX, FIXTURE.project_id, WINDOW_START);

    const queries = pool.businessQueries();
    expect(queries.length).toBe(6);
    for (const query of queries) {
      expect(query.sql).toContain("tenant_id = $1");
      expect(query.sql).not.toContain("SELECT *");
    }
  });

  it("TC-PROJVIEW-REPO-8 调用口径排除 debug 调用（C-60 / SLI-R-03）", async () => {
    const pool = new FakePool();
    const repository = new PostgresProjectOverviewRepository(asPool(pool));

    await repository.load(CTX, FIXTURE.project_id, WINDOW_START);

    const calls = pool
      .businessQueries()
      .filter((query) => query.sql.includes("FROM call_records cr"));
    expect(calls).toHaveLength(2);
    for (const query of calls) {
      expect(query.sql).toContain("cr.call_kind <> 'debug'");
    }
  });

  it("TC-PROJVIEW-REPO-9 在线 / 离线按智能体聚合（占比不会超过 100%）", async () => {
    const pool = new FakePool();
    const repository = new PostgresProjectOverviewRepository(asPool(pool));

    await repository.load(CTX, FIXTURE.project_id, WINDOW_START);

    const sql =
      pool.businessQueries().find((query) => query.sql.includes("WITH scoped"))?.sql ?? "";
    expect(sql).toContain("GROUP BY d.agent_id");
    expect(sql).toContain("bool_or(d.runtime_status = 'online')");
    expect(sql).toContain("bool_or(d.runtime_status = 'offline')");
    expect(sql).toContain("count(*) FILTER (WHERE has_online)");
    expect(sql).toContain("NOT has_online AND has_offline");
  });

  it("TC-PROJVIEW-REPO-10 成功率是比例（分母为零时为 NULL），P99 是 percentile_cont", async () => {
    const pool = new FakePool();
    const repository = new PostgresProjectOverviewRepository(asPool(pool));

    await repository.load(CTX, FIXTURE.project_id, WINDOW_START);

    const sql =
      pool.businessQueries().find((query) => query.sql.includes("today_calls"))?.sql ?? "";
    expect(sql).toContain("NULLIF(count(*), 0)");
    expect(sql).toContain("percentile_cont(0.99) WITHIN GROUP (ORDER BY cr.duration_ms)");
  });

  it("TC-PROJVIEW-REPO-11 Top 错误只取失败调用且必须有 biz_code，条数封顶 10", async () => {
    const pool = new FakePool();
    const repository = new PostgresProjectOverviewRepository(asPool(pool));

    await repository.load(CTX, FIXTURE.project_id, WINDOW_START);

    const sql =
      pool.businessQueries().find((query) => query.sql.includes("biz_code AS code"))?.sql ?? "";
    expect(sql).toContain("cr.result <> 'success'");
    expect(sql).toContain("cr.biz_code IS NOT NULL");
    expect(sql).toContain("LIMIT $4");
    expect(
      pool.businessQueries().find((query) => query.sql.includes("biz_code AS code"))?.params,
    ).toEqual([FIXTURE.tenant_id, FIXTURE.project_id, WINDOW_START, 10]);
  });

  it("TC-PROJVIEW-REPO-12 六组聚合在**同一个事务**里读出（九张卡必须是同一时刻的快照）", async () => {
    const pool = new FakePool();
    const repository = new PostgresProjectOverviewRepository(asPool(pool));

    await repository.load(CTX, FIXTURE.project_id, WINDOW_START);

    // 一次 `load` 只开一个事务：BEGIN / COMMIT 各一次。
    const begins = pool.recorded.filter((query) => query.sql.trim() === "BEGIN");
    const commits = pool.recorded.filter((query) => query.sql.trim() === "COMMIT");
    expect(begins).toHaveLength(1);
    expect(commits).toHaveLength(1);
    expect(pool.released).toBe(1);
  });

  it("TC-PROJVIEW-REPO-13 告警数只数未确认的（status = 'firing'）", async () => {
    const pool = new FakePool();
    const repository = new PostgresProjectOverviewRepository(asPool(pool));

    await repository.load(CTX, FIXTURE.project_id, WINDOW_START);

    const sql =
      pool.businessQueries().find((query) => query.sql.includes("FROM alerts al"))?.sql ?? "";
    expect(sql).toContain("al.status = 'firing'");
  });
  it("TC-PROJVIEW-REPO-14 项目查询命中 → 返回项目行（显示名可为 null）", async () => {
    const pool = new FakePool([
      {
        contains: "FROM projects p",
        rows: [{ id: FIXTURE.project_id, name: "platform", display_name: null }],
      },
    ]);
    const repository = new PostgresTopologyRepository(asPool(pool));

    const project = await repository.findProject(CTX, FIXTURE.project_id);

    expect(project).toEqual({
      id: FIXTURE.project_id,
      name: "platform",
      display_name: null,
    });
  });

  it("TC-PROJVIEW-REPO-15 环境过滤落到 SQL 上（$3），不给过滤时不带该占位符", async () => {
    const pool = new FakePool();
    const repository = new PostgresTopologyRepository(asPool(pool));

    await repository.listEnvironments(CTX, FIXTURE.project_id, FIXTURE.environment_id);

    const filtered = pool.businessQueries()[0]?.sql ?? "";
    expect(filtered).toContain("AND e.id = $3");
    expect(pool.businessQueries()[0]?.params).toEqual([
      FIXTURE.tenant_id,
      FIXTURE.project_id,
      FIXTURE.environment_id,
    ]);

    const plainPool = new FakePool();
    const plain = new PostgresTopologyRepository(asPool(plainPool));
    await plain.listEnvironments(CTX, FIXTURE.project_id);

    expect(plainPool.businessQueries()[0]?.sql).not.toContain("$3");
    expect(plainPool.businessQueries()[0]?.params).toHaveLength(2);
  });

  it("TC-PROJVIEW-REPO-16 空的 id 集合直接返回空数组，不发 SQL（省一次往返）", async () => {
    const pool = new FakePool();
    const repository = new PostgresTopologyRepository(asPool(pool));

    expect(await repository.listCapabilities(CTX, [])).toEqual([]);
    expect(await repository.listAgents(CTX, [])).toEqual([]);
    expect(pool.businessQueries()).toHaveLength(0);
  });

  it("TC-PROJVIEW-REPO-17 六组聚合映射成一张快照（显示名优先、Top 错误按 biz_code）", async () => {
    const pool = new FakePool([
      {
        contains: "FROM projects p",
        rows: [{ name: "platform", display_name: "智能体平台" }],
      },
      { contains: "FROM environments e", rows: [{ total: "2" }] },
      {
        contains: "WITH scoped AS",
        rows: [{ agent_count: "5", online_count: "3", offline_count: "1" }],
      },
      {
        contains: "percentile_cont(0.99)",
        rows: [{ today_calls: "1200", success_rate: "0.9975", p99_latency_ms: 812.4 }],
      },
      { contains: "FROM alerts al", rows: [{ total: "2" }] },
      {
        contains: "cr.biz_code AS code",
        rows: [
          { code: 50001, total: "7" },
          { code: 50002, total: "3" },
        ],
      },
    ]);
    const repository = new PostgresProjectOverviewRepository(asPool(pool));

    const snapshot = await repository.load(CTX, FIXTURE.project_id, WINDOW_START);

    expect(snapshot).toEqual({
      project_name: "智能体平台",
      environment_count: 2,
      agent_count: 5,
      online_count: 3,
      offline_count: 1,
      today_calls: 1200,
      success_rate: "0.9975",
      p99_latency_ms: 812.4,
      alert_count: 2,
      top_errors: [
        { code: 50001, count: 7 },
        { code: 50002, count: 3 },
      ],
    });
  });

  it("TC-PROJVIEW-REPO-18 项目显示名为空时回落内部名；项目行缺失时项目名为空", async () => {
    const pool = new FakePool([
      {
        contains: "FROM projects p",
        rows: [{ name: "platform", display_name: null }],
      },
    ]);
    const repository = new PostgresProjectOverviewRepository(asPool(pool));

    const snapshot = await repository.load(CTX, FIXTURE.project_id, WINDOW_START);

    // 显示名优先、为空回落内部名（console-views §2.5 的全局唯一呈现）。
    expect(snapshot.project_name).toBe("platform");

    const emptyPool = new FakePool();
    const empty = new PostgresProjectOverviewRepository(asPool(emptyPool));

    const emptySnapshot = await empty.load(CTX, FIXTURE.project_id, WINDOW_START);

    // 项目行读不回来时项目名是 null（**不是空串**）——用例层据此省略该字段。
    expect(emptySnapshot.project_name).toBeNull();
  });

  it("TC-PROJVIEW-REPO-19 四张表的行映射：显式列 → 领域行（列名对不上就崩）", async () => {
    const pool = new FakePool([
      {
        contains: "FROM environments e",
        rows: [{ id: FIXTURE.environment_id, name: "dev", display_name: null }],
      },
      {
        contains: "FROM agent_deployments d",
        rows: [
          {
            deployment_id: FIXTURE.deployment_id,
            environment_id: FIXTURE.environment_id,
            agent_id: FIXTURE.agent_id,
            version_id: FIXTURE.version_id,
            version: "1.0.0",
            runtime_status: "online",
            agent_name: "reviewer",
            agent_display_name: null,
          },
        ],
      },
      {
        contains: "FROM capabilities c",
        rows: [
          {
            id: "cap_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
            agent_version_id: FIXTURE.version_id,
            name: "review",
            supports_stream: true,
            supports_async: false,
            dangerous: false,
          },
        ],
      },
      {
        contains: "FROM agents a",
        rows: [{ id: FIXTURE.agent_id, name: "reviewer", display_name: null }],
      },
    ]);
    const repository = new PostgresTopologyRepository(asPool(pool));

    const environments = await repository.listEnvironments(CTX, FIXTURE.project_id);
    const deployments = await repository.listDeployments(CTX, FIXTURE.project_id);
    const capabilities = await repository.listCapabilities(CTX, [FIXTURE.version_id]);
    const agents = await repository.listAgents(CTX, [FIXTURE.agent_id]);

    expect(environments[0]).toEqual({
      id: FIXTURE.environment_id,
      name: "dev",
      display_name: null,
    });
    expect(deployments[0]).toMatchObject({
      deployment_id: FIXTURE.deployment_id,
      agent_name: "reviewer",
      runtime_status: "online",
    });
    expect(capabilities[0]).toMatchObject({
      name: "review",
      supports_stream: true,
      dangerous: false,
    });
    expect(agents[0]).toEqual({
      id: FIXTURE.agent_id,
      name: "reviewer",
      display_name: null,
    });
  });
});

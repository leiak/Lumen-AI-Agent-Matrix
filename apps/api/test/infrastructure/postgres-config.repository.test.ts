/**
 * 配置仓储（PostgreSQL）—— **SQL 纪律**。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id`；跨表 JOIN 的**两侧**都带；
 *   - ES-54：禁止 `SELECT *`；
 *   - ADR-0010 决策 1 / 10：业务写、审计写、发件箱写在**同一个事务**里；
 *     `dedupe_key` 按 `事件类型:聚合类型:聚合 id:作用域版本` 构造（A-27 的四段格式）；
 *   - C-144：配置写入落**部署层**，版本号在事务内汇总。
 *
 * ## 为什么不连真库
 *
 * SQL 的**可执行性**由 `docs/data/ddl-smoke-test.sql`（M0-8 门禁）在真
 * PostgreSQL 16 上验证；这里负责的是"**这条 SQL 问对了没有**"——
 * 尤其是"租户条件漏没漏"与"幂等键会不会撞车"。
 *
 * ## 最要紧的一条：版本号必须在事务里算
 *
 * `event_outbox.dedupe_key` 全局唯一，而它的第四段是作用域版本号。
 * 若"先读版本、再写配置、再拼幂等键"，两个并发写者会读到**同一个**版本号，
 * 拼出**同一个**幂等键，第二个写者撞唯一约束、整笔回滚。
 * 所以断言的是**语句顺序**：upsert → 汇总版本 → 审计 → 发件箱。
 *
 * 用例编号：TC-CONFIG-REPO-1 ~ TC-CONFIG-REPO-13。
 */

import type { Pool } from "pg";

import { PostgresConfigRepository } from "../../src/infrastructure/config/postgres-config.repository";
import type { DeploymentConfigWrite } from "../../src/application/config/config.repository";
import { FakePool, FIXTURE, requestContext, setConfigCalls } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/** 一次写入的载荷（配置 + 审计 + 事件）。 */
function write(overrides: Partial<DeploymentConfigWrite> = {}): DeploymentConfigWrite {
  return {
    deployment_id: FIXTURE.deployment_id,
    items: { timeout_ms: 5000 },
    audit: {
      action: "config.update",
      resource_type: "config",
      resource_id: FIXTURE.deployment_id,
      detail: { agent_id: FIXTURE.agent_id, changed_fields: ["timeout_ms"] },
    },
    outbox: {
      event_type: "config.updated",
      aggregate_type: "deployment",
      aggregate_id: FIXTURE.deployment_id,
      payload: { agent_id: FIXTURE.agent_id, changed_fields: ["timeout_ms"] },
    },
    ...overrides,
  };
}

describe("配置仓储的租户与列纪律", () => {
  it("TC-CONFIG-REPO-1 每条 SQL 都带 tenant_id，且不是 SELECT *", async () => {
    const pool = new FakePool();
    const repository = new PostgresConfigRepository(asPool(pool));

    await repository.listItems(CTX, [
      { scope_type: "platform", scope_id: "platform" },
      { scope_type: "deployment", scope_id: FIXTURE.deployment_id },
    ]);
    await repository.listAgentDeployments(CTX, FIXTURE.agent_id);
    await repository.listAgentDeploymentsForMember(CTX, FIXTURE.agent_id, FIXTURE.subject);
    await repository.findDeployment(CTX, FIXTURE.agent_id, FIXTURE.deployment_id);
    await repository.listInstanceIds(CTX, FIXTURE.deployment_id);
    await repository.applyDeploymentConfig(CTX, write());

    const queries = pool.businessQueries();
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      expect(query.sql).toContain("tenant_id");
      expect(query.sql).not.toContain("SELECT *");
    }
  });

  it("TC-CONFIG-REPO-2 事务里设了租户上下文", async () => {
    const pool = new FakePool();
    const repository = new PostgresConfigRepository(asPool(pool));

    await repository.listInstanceIds(CTX, FIXTURE.deployment_id);

    const configs = setConfigCalls(pool);
    expect(configs.find((config) => config.name === "app.tenant_id")?.value).toBe(
      FIXTURE.tenant_id,
    );
  });

  it("TC-CONFIG-REPO-3 一次读回全部层：作用域对用 unnest 展开，不拼一串 OR", async () => {
    const pool = new FakePool([
      {
        contains: "unnest($2::text[]",
        rows: [
          {
            scope_type: "platform",
            scope_id: "platform",
            key: "mode",
            value_json: "fast",
            version: 1,
            updated_at: "2026-12-27T00:00:00.000Z",
          },
        ],
      },
    ]);
    const repository = new PostgresConfigRepository(asPool(pool));

    const rows = await repository.listItems(CTX, [
      { scope_type: "platform", scope_id: "platform" },
      { scope_type: "tenant", scope_id: FIXTURE.tenant_id },
    ]);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("unnest($2::text[], $3::text[])");
    expect(pool.businessQueries()[0]?.params).toEqual([
      FIXTURE.tenant_id,
      ["platform", "tenant"],
      ["platform", FIXTURE.tenant_id],
    ]);
    expect(rows[0]?.key).toBe("mode");
  });

  it("TC-CONFIG-REPO-4 部署查询排除已删除的部署；项目过滤落到 $3，不给时不带该占位符", async () => {
    const pool = new FakePool();
    const repository = new PostgresConfigRepository(asPool(pool));

    await repository.listAgentDeployments(CTX, FIXTURE.agent_id, FIXTURE.project_id);

    const filtered = pool.businessQueries()[0];
    expect(filtered?.sql).toContain("status <> 'deleted'");
    expect(filtered?.sql).toContain("AND project_id = $3");
    expect(filtered?.params).toEqual([FIXTURE.tenant_id, FIXTURE.agent_id, FIXTURE.project_id]);

    const plainPool = new FakePool();
    const plain = new PostgresConfigRepository(asPool(plainPool));
    await plain.listAgentDeployments(CTX, FIXTURE.agent_id);

    expect(plainPool.businessQueries()[0]?.sql).not.toContain("$3");
    expect(plainPool.businessQueries()[0]?.params).toHaveLength(2);
  });

  it("TC-CONFIG-REPO-5 成员可见范围的 JOIN 两侧都带 tenant_id（ES-56）", async () => {
    const pool = new FakePool();
    const repository = new PostgresConfigRepository(asPool(pool));

    await repository.listAgentDeploymentsForMember(CTX, FIXTURE.agent_id, FIXTURE.subject);

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("m.tenant_id = d.tenant_id");
    expect(sql).toContain("d.tenant_id = $1");
    expect(sql).toContain("m.user_id = $3");
  });

  it("TC-CONFIG-REPO-6 找部署与列实例都排除已删除部署；实例按 id 升序", async () => {
    const pool = new FakePool();
    const repository = new PostgresConfigRepository(asPool(pool));

    await repository.findDeployment(CTX, FIXTURE.agent_id, FIXTURE.deployment_id);
    await repository.listInstanceIds(CTX, FIXTURE.deployment_id);

    const findSql = pool.businessQueries()[0]?.sql ?? "";
    expect(findSql).toContain("status <> 'deleted'");
    expect(findSql).toContain("LIMIT 1");
    expect(pool.businessQueries()[1]?.sql).toContain("ORDER BY id");
  });
});

describe("配置写入的事务边界", () => {
  it("TC-CONFIG-REPO-7 一次写入只开一个事务（BEGIN / COMMIT 各一次）", async () => {
    const pool = new FakePool();
    const repository = new PostgresConfigRepository(asPool(pool));

    await repository.applyDeploymentConfig(CTX, write({ items: { a: 1, b: 2 } }));

    const begins = pool.recorded.filter((query) => /^\s*BEGIN\s*$/i.test(query.sql));
    const commits = pool.recorded.filter((query) => /^\s*COMMIT\s*$/i.test(query.sql));
    expect(begins).toHaveLength(1);
    expect(commits).toHaveLength(1);
    expect(pool.released).toBe(1);
  });

  it("TC-CONFIG-REPO-8 每个键一条 upsert：作用域固定为 deployment，冲突键是四元组", async () => {
    const pool = new FakePool();
    const repository = new PostgresConfigRepository(asPool(pool));

    await repository.applyDeploymentConfig(CTX, write({ items: { a: 1, b: 2 } }));

    const upserts = pool
      .businessQueries()
      .filter((query) => query.sql.includes("INSERT INTO agent_config_items"));
    expect(upserts).toHaveLength(2);
    const sql = upserts[0]?.sql ?? "";
    expect(sql).toContain("'deployment'");
    expect(sql).toContain("ON CONFLICT (tenant_id, scope_type, scope_id, key)");
    expect(sql).toContain("version = agent_config_items.version + 1");
  });

  it("TC-CONFIG-REPO-9 写 null 时序列化成 JSON null（不是 SQL NULL）", async () => {
    const pool = new FakePool();
    const repository = new PostgresConfigRepository(asPool(pool));

    await repository.applyDeploymentConfig(CTX, write({ items: { retry: null } }));

    const upsert = pool
      .businessQueries()
      .find((query) => query.sql.includes("INSERT INTO agent_config_items"));
    // 第 5 个参数是 value_json。
    expect(upsert?.params[4]).toBe("null");
  });

  it("TC-CONFIG-REPO-10 版本合计在事务内汇总（upsert 之后、审计之前）", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO agent_config_items", rows: [] },
      { contains: "COALESCE(SUM(version)", rows: [{ scope_version: 7 }] },
      {
        contains: "scope_type = 'deployment'",
        rows: [
          {
            scope_type: "deployment",
            scope_id: FIXTURE.deployment_id,
            key: "timeout_ms",
            value_json: 5000,
            version: 7,
            updated_at: "2026-12-27T00:00:00.000Z",
          },
        ],
      },
    ]);
    const repository = new PostgresConfigRepository(asPool(pool));

    const result = await repository.applyDeploymentConfig(CTX, write());

    expect(result.scope_version).toBe(7);
    const order = pool.businessQueries().map((query) => query.sql);
    const upsertAt = order.findIndex((sql) => sql.includes("INSERT INTO agent_config_items"));
    const sumAt = order.findIndex((sql) => sql.includes("COALESCE(SUM(version)"));
    const auditAt = order.findIndex((sql) => sql.includes("INSERT INTO audit_events"));
    expect(upsertAt).toBeLessThan(sumAt);
    expect(sumAt).toBeLessThan(auditAt);
  });

  it("TC-CONFIG-REPO-11 审计行写 config.update，detail 里**没有**配置值", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO agent_config_items", rows: [] },
      { contains: "COALESCE(SUM(version)", rows: [{ scope_version: 1 }] },
      { contains: "scope_type = 'deployment'", rows: [] },
    ]);
    const repository = new PostgresConfigRepository(asPool(pool));

    await repository.applyDeploymentConfig(CTX, write({ items: { token: "secret://tenant/k1" } }));

    const audit = pool
      .businessQueries()
      .find((query) => query.sql.includes("INSERT INTO audit_events"));
    expect(audit?.params[5]).toBe("config.update");
    expect(audit?.params[6]).toBe("config");
    // 详情里只有键名，**没有值**（值可能含 secret:// 引用）。
    expect(audit?.params[9]).toContain("timeout_ms");
    expect(audit?.params[9]).not.toContain("secret://");
  });

  it("TC-CONFIG-REPO-12 发件箱的幂等键是 事件类型:聚合类型:聚合 id:作用域版本", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO agent_config_items", rows: [] },
      { contains: "COALESCE(SUM(version)", rows: [{ scope_version: 7 }] },
      { contains: "scope_type = 'deployment'", rows: [] },
    ]);
    const repository = new PostgresConfigRepository(asPool(pool));

    await repository.applyDeploymentConfig(CTX, write());

    const outbox = pool
      .businessQueries()
      .find((query) => query.sql.includes("INSERT INTO event_outbox"));
    expect(outbox?.params[3]).toBe("config.updated");
    expect(outbox?.params[4]).toBe("deployment");
    expect(outbox?.params[5]).toBe(FIXTURE.deployment_id);
    expect(outbox?.params[7]).toBe(`config.updated:deployment:${FIXTURE.deployment_id}:7`);
    // 载荷里补上了写入后的作用域版本。
    expect(outbox?.params[6]).toContain('"version":7');
  });

  it("TC-CONFIG-REPO-13 事务里任何一条语句失败 → 整笔回滚（配置、审计、事件都不落）", async () => {
    const pool = new FakePool([
      {
        contains: "INSERT INTO agent_config_items",
        rows: [],
        error: new Error("duplicate key value violates unique constraint"),
      },
    ]);
    const repository = new PostgresConfigRepository(asPool(pool));

    await expect(repository.applyDeploymentConfig(CTX, write())).rejects.toThrow(
      "duplicate key value violates unique constraint",
    );

    const rollbacks = pool.recorded.filter((query) => /^\s*ROLLBACK\s*$/i.test(query.sql));
    expect(rollbacks).toHaveLength(1);
    // 审计与事件**没有**被写出去。
    const audit = pool.businessQueries().find((query) => query.sql.includes("audit_events"));
    const outbox = pool.businessQueries().find((query) => query.sql.includes("event_outbox"));
    expect(audit).toBeUndefined();
    expect(outbox).toBeUndefined();
  });
});

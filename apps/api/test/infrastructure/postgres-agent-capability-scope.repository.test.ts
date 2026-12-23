/**
 * 智能体能力白名单仓储（PostgreSQL 实现）——SQL 纪律与分支逻辑。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id` 条件；
 *   - ES-54：禁止 `SELECT *`；
 *   - C-10：租户边界来自 `ctx`，不取自入参；
 *   - C-49：`agent_versions.manifest` 是唯一真源，`capabilities` 表只是
 *     **派生索引**——它可以重建，但不能当独立事实写。
 *
 * 用例编号：TC-CAP-REPO-1 ~ TC-CAP-REPO-5。
 *
 * ## 为什么不连真库
 *
 * SQL 的**可执行性**由 `docs/data/ddl-smoke-test.sql`（M0-8 门禁）在真
 * PostgreSQL 16 上验证；这里负责的是"**这条 SQL 问对了没有**"。
 */

import type { Pool } from "pg";

import { PostgresAgentCapabilityScopeRepository } from "../../src/infrastructure/observability/postgres-agent-capability-scope.repository";
import { FakePool, FIXTURE, requestContext, setConfigCalls } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

describe("智能体能力白名单仓储", () => {
  describe("TC-CAP-REPO-1 SQL 纪律", () => {
    it("SQL 显式带 tenant_id / project_id / agent_id 条件", async () => {
      const pool = new FakePool([{ contains: "FROM capabilities", rows: [{ name: "review" }] }]);
      const repo = new PostgresAgentCapabilityScopeRepository(asPool(pool));

      await repo.listDeclaredCapabilities(CTX, FIXTURE.agent_id, FIXTURE.project_id);

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("tenant_id");
      expect(sql).toContain("project_id");
      expect(sql).toContain("agent_id");
    });

    it("不用 SELECT *", async () => {
      const pool = new FakePool([{ contains: "FROM capabilities", rows: [{ name: "review" }] }]);
      const repo = new PostgresAgentCapabilityScopeRepository(asPool(pool));

      await repo.listDeclaredCapabilities(CTX, FIXTURE.agent_id, FIXTURE.project_id);

      expect(pool.businessQueries()[0]?.sql).not.toMatch(/SELECT\s+\*/i);
    });

    it("在带租户上下文的事务里执行（RLS 兜底）", async () => {
      const pool = new FakePool([{ contains: "FROM capabilities", rows: [{ name: "review" }] }]);
      const repo = new PostgresAgentCapabilityScopeRepository(asPool(pool));

      await repo.listDeclaredCapabilities(CTX, FIXTURE.agent_id, FIXTURE.project_id);

      const configs = setConfigCalls(pool);
      expect(configs.length).toBeGreaterThan(0);
      expect(configs.some((entry) => entry.value === FIXTURE.tenant_id)).toBe(true);
    });

    it("租户 id 来自 ctx 而不是入参", async () => {
      const pool = new FakePool([{ contains: "FROM capabilities", rows: [{ name: "review" }] }]);
      const repo = new PostgresAgentCapabilityScopeRepository(asPool(pool));

      await repo.listDeclaredCapabilities(CTX, FIXTURE.agent_id, FIXTURE.project_id);

      const params = pool.businessQueries()[0]?.params ?? [];
      expect(params).toContain(FIXTURE.tenant_id);
      expect(params).toContain(FIXTURE.project_id);
      expect(params).toContain(FIXTURE.agent_id);
    });
  });

  describe("TC-CAP-REPO-2 结果形状", () => {
    it("返回能力名清单", async () => {
      const pool = new FakePool([
        {
          contains: "FROM capabilities",
          rows: [{ name: "echo" }, { name: "review" }],
        },
      ]);
      const repo = new PostgresAgentCapabilityScopeRepository(asPool(pool));

      const names = await repo.listDeclaredCapabilities(CTX, FIXTURE.agent_id, FIXTURE.project_id);

      expect(names).toEqual(["echo", "review"]);
    });

    it("没有声明任何能力时返回空清单（不是 null）", async () => {
      const pool = new FakePool([{ contains: "FROM capabilities", rows: [] }]);
      const repo = new PostgresAgentCapabilityScopeRepository(asPool(pool));

      const names = await repo.listDeclaredCapabilities(CTX, FIXTURE.agent_id, FIXTURE.project_id);

      expect(names).toEqual([]);
    });
  });
});

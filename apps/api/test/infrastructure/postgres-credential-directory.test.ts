/**
 * 凭证目录（PostgreSQL 读模型）测试。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `agent_credentials_inbound` /
 *     `agent_credentials_outbound`；
 *   - `docs/platform/console-views.md` §4（凭证 Tab 同时要 `inbound_count` 与
 *     `outbound_count`）与 §5.5（凭证列表端点）；
 *   - `docs/contracts/openapi.yaml` 的 `listCredentials`；
 *   - 规则 ES-54（禁 `SELECT *`）、ES-56（每条查询带 `tenant_id`）。
 *
 * ## 这个读模型的关键性质
 *
 * 它把两张表当成**一个集合**：一次 UNION 查询完成全局排序、全局分页、全局计数。
 * 而且它**只 SELECT 展示字段**——`key_hash` / `key_lookup` / `ciphertext` /
 * `kek_id` / `secret_ref` 这些列根本不出现在它的 SQL 里。
 *
 * 用例编号：TC-CRED-DIR-REPO-1 ~ TC-CRED-DIR-REPO-3。
 */

import type { Pool } from "pg";

import { PostgresCredentialDirectory } from "../../src/infrastructure/credentials/postgres-credential-directory";
import { FakePool, FIXTURE, requestContext } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

function directory(pool: FakePool): PostgresCredentialDirectory {
  return new PostgresCredentialDirectory(asPool(pool));
}

/** 目录返回的行形状（`direction` 由 SQL 的字面量给出）。 */
const ROW = {
  id: FIXTURE.credential_id,
  agent_id: FIXTURE.agent_id,
  direction: "inbound",
  type: "api_key",
  key_prefix: "ak_test_ab12",
  status: "active",
  expires_at: new Date("2027-01-01T00:00:00.000Z"),
  last_used_at: null,
  created_at: new Date("2026-01-01T00:00:00.000Z"),
};

describe("PostgresCredentialDirectory", () => {
  describe("TC-CRED-DIR-REPO-1 跨方向合并", () => {
    it("一条查询同时覆盖两张表（UNION ALL）", async () => {
      const pool = new FakePool([{ contains: "FROM agent_credentials_outbound", rows: [ROW] }]);

      await directory(pool).findById(CTX, FIXTURE.agent_id, FIXTURE.credential_id);

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("agent_credentials_outbound");
      expect(sql).toContain("agent_credentials_inbound");
      expect(sql).toContain("UNION ALL");
    });

    it("命中行 → 返回带 direction 的视图；NULL 时间列归一为 undefined", async () => {
      const pool = new FakePool([{ contains: "FROM agent_credentials_outbound", rows: [ROW] }]);

      const found = await directory(pool).findById(CTX, FIXTURE.agent_id, FIXTURE.credential_id);

      expect(found).toEqual({
        id: FIXTURE.credential_id,
        agent_id: FIXTURE.agent_id,
        direction: "inbound",
        type: "api_key",
        key_prefix: "ak_test_ab12",
        status: "active",
        expires_at: "2027-01-01T00:00:00.000Z",
        last_used_at: undefined,
        created_at: "2026-01-01T00:00:00.000Z",
      });
    });

    it("查不到 → null", async () => {
      const pool = new FakePool();

      const found = await directory(pool).findById(CTX, FIXTURE.agent_id, FIXTURE.credential_id);

      expect(found).toBeNull();
    });
  });

  describe("TC-CRED-DIR-REPO-2 列表：全局排序与全局分页", () => {
    it("COUNT(*) 与分页查询覆盖同一份 UNION，且在同一事务里", async () => {
      const pool = new FakePool([
        { contains: "COUNT(*)", rows: [{ total: 42 }] },
        { contains: "ORDER BY created_at DESC", rows: [ROW] },
      ]);

      const result = await directory(pool).listByAgent(CTX, FIXTURE.agent_id, 3, 20);

      expect(result.total).toBe(42);
      expect(result.items).toHaveLength(1);
      const sql = pool.businessQueries().map((query) => query.sql);
      expect(sql[0]).toContain("COUNT(*)");
      expect(sql[1]).toContain("ORDER BY created_at DESC, id DESC");
      expect(sql[1]).toContain("LIMIT");
      expect(sql[1]).toContain("OFFSET");
      const all = pool.recorded.map((query) => query.sql);
      expect(all).toContain("BEGIN");
      expect(all).toContain("COMMIT");
    });

    it("LIMIT / OFFSET 与 page / page_size 对得上（第 3 页、每页 20 → OFFSET 40）", async () => {
      const pool = new FakePool([
        { contains: "COUNT(*)", rows: [{ total: 42 }] },
        { contains: "ORDER BY created_at DESC", rows: [] },
      ]);

      await directory(pool).listByAgent(CTX, FIXTURE.agent_id, 3, 20);

      const page = pool.businessQueries()[1];
      expect(page?.params).toContainEqual(20);
      expect(page?.params).toContainEqual(40);
    });

    it("每条查询都带 tenant_id 条件（ES-56）", async () => {
      const pool = new FakePool([
        { contains: "COUNT(*)", rows: [{ total: 0 }] },
        { contains: "ORDER BY created_at DESC", rows: [] },
      ]);

      await directory(pool).listByAgent(CTX, FIXTURE.agent_id, 1, 20);

      const statements = pool
        .businessQueries()
        .filter((query) => /^\s*(SELECT|UPDATE|DELETE)/i.test(query.sql));
      expect(statements.length).toBeGreaterThan(0);
      for (const query of statements) {
        expect(query.sql).toMatch(/tenant_id\s*=\s*\$/i);
      }
    });
  });

  describe("TC-CRED-DIR-REPO-3 读模型即白名单", () => {
    it("SQL 里**不出现**任何密钥材料列", async () => {
      const pool = new FakePool([
        { contains: "COUNT(*)", rows: [{ total: 0 }] },
        { contains: "ORDER BY created_at DESC", rows: [] },
      ]);

      await directory(pool).listByAgent(CTX, FIXTURE.agent_id, 1, 20);
      await directory(pool).findById(CTX, FIXTURE.agent_id, FIXTURE.credential_id);

      const sql = pool
        .businessQueries()
        .map((query) => query.sql)
        .join("\n");
      for (const forbidden of ["key_hash", "key_lookup", "ciphertext", "kek_id", "secret_ref"]) {
        expect(sql).not.toContain(forbidden);
      }
      expect(sql).not.toContain("SELECT *");
    });
  });
});

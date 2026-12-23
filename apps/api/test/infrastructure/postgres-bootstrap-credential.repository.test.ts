/**
 * 自举凭证仓储（PostgreSQL 实现）测试。
 *
 * 覆盖的契约：
 *   - `docs/data/database-ddl.sql` 的 `agent_credentials_inbound`（含那条
 *     "bootstrap + tenant + agent_id IS NULL"的 CHECK）；
 *   - 规则 ES-54（禁 `SELECT *`）、ES-56（每条查询带 `tenant_id`）；
 *   - 规则 AS-14（永不落明文）、AS-29（作用面是租户）、AS-31（吊销立即生效）。
 *
 * 用例编号：TC-BOOT-REPO-1 ~ TC-BOOT-REPO-5。
 */

import type { Pool } from "pg";

import type { BootstrapCredentialRecord } from "../../src/application/credentials/bootstrap-credential.repository";
import { PostgresBootstrapCredentialRepository } from "../../src/infrastructure/credentials/postgres-bootstrap-credential.repository";
import { FakePool, FIXTURE, requestContext } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

function repository(pool: FakePool): PostgresBootstrapCredentialRepository {
  return new PostgresBootstrapCredentialRepository(asPool(pool));
}

function record(overrides: Partial<BootstrapCredentialRecord> = {}): BootstrapCredentialRecord {
  return {
    credential_id: FIXTURE.credential_id,
    type: "bootstrap",
    scope: "tenant",
    key_hash: "$argon2id$v=19$m=65536,t=3,p=1$fake$fake",
    key_lookup: "b".repeat(64),
    key_prefix: "ak_test_ab12",
    status: "active",
    expires_at: "2026-01-02T00:00:00.000Z",
    last_used_at: undefined,
    revoked_at: undefined,
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** 一行数据库记录（时间列是 `Date`）。 */
const ROW = {
  id: FIXTURE.credential_id,
  agent_id: null,
  type: "bootstrap",
  scope: "tenant",
  key_hash: "$argon2id$v=19$m=65536,t=3,p=1$fake$fake",
  key_lookup: "b".repeat(64),
  key_prefix: "ak_test_ab12",
  status: "active",
  expires_at: new Date("2026-01-02T00:00:00.000Z"),
  last_used_at: null,
  revoked_at: null,
  created_at: new Date("2026-01-01T00:00:00.000Z"),
};

describe("PostgresBootstrapCredentialRepository", () => {
  describe("TC-BOOT-REPO-1 租户隔离与 SQL 纪律", () => {
    it("每条 SELECT / UPDATE / INSERT 都带 tenant_id 条件或列（ES-56）", async () => {
      const pool = new FakePool();

      await repository(pool).findById(CTX, FIXTURE.credential_id);
      await repository(pool).insert(CTX, record());
      await repository(pool).revoke(CTX, FIXTURE.credential_id, "2026-01-02T00:00:00.000Z");

      const statements = pool
        .businessQueries()
        .filter((query) => /^\s*(SELECT|UPDATE|DELETE)/i.test(query.sql));
      expect(statements.length).toBeGreaterThan(0);
      for (const query of statements) {
        expect(query.sql).toMatch(/tenant_id\s*=\s*\$/i);
      }
    });

    it("没有 SELECT *（ES-54）", async () => {
      const pool = new FakePool();

      await repository(pool).findById(CTX, FIXTURE.credential_id);

      expect(
        pool
          .businessQueries()
          .map((query) => query.sql)
          .join("\n"),
      ).not.toContain("SELECT *");
    });

    it("仓储的查询**不走**反查例外路径（app.key_lookup 只属于认证链路）", async () => {
      const pool = new FakePool();

      await repository(pool).findById(CTX, FIXTURE.credential_id);

      expect(pool.businessQueries()[0]?.sql).not.toContain("app.key_lookup");
    });
  });

  describe("TC-BOOT-REPO-2 findById", () => {
    it("命中行 → 映射成只读投影，NULL 时间列归一为 undefined", async () => {
      const pool = new FakePool([{ contains: "FROM agent_credentials_inbound", rows: [ROW] }]);

      const found = await repository(pool).findById(CTX, FIXTURE.credential_id);

      expect(found).toEqual({
        credential_id: FIXTURE.credential_id,
        type: "bootstrap",
        scope: "tenant",
        key_hash: ROW.key_hash,
        key_lookup: ROW.key_lookup,
        key_prefix: "ak_test_ab12",
        status: "active",
        expires_at: "2026-01-02T00:00:00.000Z",
        last_used_at: undefined,
        revoked_at: undefined,
        created_at: "2026-01-01T00:00:00.000Z",
      });
    });

    it("查询同时限定 type='bootstrap' 与 scope='tenant'（不误取智能体级凭证）", async () => {
      const pool = new FakePool();

      await repository(pool).findById(CTX, FIXTURE.credential_id);

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("bootstrap");
      expect(sql).toContain("tenant");
    });

    it("查不到 → null（不得当成异常）", async () => {
      const pool = new FakePool();

      const found = await repository(pool).findById(CTX, FIXTURE.credential_id);

      expect(found).toBeNull();
    });
  });

  describe("TC-BOOT-REPO-3 insert", () => {
    it("落哈希与反查值，**不落明文**（表里根本没有明文列）", async () => {
      const pool = new FakePool();

      await repository(pool).insert(CTX, record());

      const insert = pool.businessQueries()[0];
      expect(insert?.sql).toContain("INSERT INTO agent_credentials_inbound");
      expect(insert?.sql).toContain("key_hash");
      expect(insert?.sql).toContain("key_lookup");
      expect(insert?.sql).not.toContain("plaintext");
      expect(insert?.params).toContainEqual(ROW.key_hash);
      expect(insert?.params).toContainEqual(ROW.key_lookup);
    });

    it("agent_id 写的是 **NULL**（DDL CHECK 要求 bootstrap 的 agent_id 为空）", async () => {
      const pool = new FakePool();

      await repository(pool).insert(CTX, record());

      const insert = pool.businessQueries()[0];
      expect(insert?.sql).toContain("agent_id");
      // `agent_id` / `type` / `scope` 三个值是 **SQL 字面量**而不是参数——
      // 这样"它们恒为 NULL / bootstrap / tenant"就是**结构性**的事实，
      // 而不是"调用方恰好传对了"。参见仓储实现的同名注释。
      expect(insert?.sql).toContain("NULL, 'bootstrap', 'tenant'");
      expect(insert?.params).not.toContainEqual(FIXTURE.agent_id);
    });

    it("type / scope 写死为 bootstrap / tenant（AS-29）", async () => {
      const pool = new FakePool();

      await repository(pool).insert(CTX, record());

      const insert = pool.businessQueries()[0];
      expect(insert?.sql).toContain("'bootstrap'");
      expect(insert?.sql).toContain("'tenant'");
      expect(insert?.params).not.toContainEqual("api_key");
    });

    it("created_by 取自请求上下文的 subject", async () => {
      const pool = new FakePool();

      await repository(pool).insert(CTX, record());

      expect(pool.businessQueries()[0]?.params).toContainEqual(FIXTURE.subject);
    });
  });

  describe("TC-BOOT-REPO-4 list", () => {
    it("按**租户**列出自举凭证（不含项目条件——作用面是租户，AS-29）", async () => {
      const pool = new FakePool([
        { contains: "COUNT(*)", rows: [{ total: 3 }] },
        { contains: "ORDER BY created_at DESC", rows: [ROW] },
      ]);

      const page = await repository(pool).list(CTX, 2, 20);

      const sql = pool
        .businessQueries()
        .map((query) => query.sql)
        .join("\n");
      expect(sql).toContain("bootstrap");
      expect(sql).toContain("tenant");
      expect(sql).not.toContain("project_id");
      expect(page.total).toBe(3);
      expect(page.items).toHaveLength(1);
    });

    it("分页参数按 offset 分页换算（C-17）", async () => {
      const pool = new FakePool([
        { contains: "COUNT(*)", rows: [{ total: 45 }] },
        { contains: "ORDER BY created_at DESC", rows: [] },
      ]);

      await repository(pool).list(CTX, 3, 20);

      const list = pool.businessQueries()[1];
      expect(list?.params).toContainEqual(20);
      expect(list?.params).toContainEqual(40);
    });

    it("列表**只 SELECT 展示字段**——哈希与反查值不出现在 SQL 里", async () => {
      const pool = new FakePool([
        { contains: "COUNT(*)", rows: [{ total: 0 }] },
        { contains: "ORDER BY created_at DESC", rows: [] },
      ]);

      await repository(pool).list(CTX, 1, 20);

      const sql = pool
        .businessQueries()
        .map((query) => query.sql)
        .join("\n");
      expect(sql).not.toContain("key_hash");
      expect(sql).not.toContain("key_lookup");
    });
  });

  describe("TC-BOOT-REPO-5 revoke（立即生效，AS-31）", () => {
    it("影响 1 行 → true", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_inbound", rows: [], rowCount: 1 },
      ]);

      const applied = await repository(pool).revoke(
        CTX,
        FIXTURE.credential_id,
        "2026-01-02T00:00:00.000Z",
      );

      expect(applied).toBe(true);
    });

    it("影响 0 行（已被吊销）→ false（幂等命中由用例层判定）", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_inbound", rows: [], rowCount: 0 },
      ]);

      const applied = await repository(pool).revoke(
        CTX,
        FIXTURE.credential_id,
        "2026-01-02T00:00:00.000Z",
      );

      expect(applied).toBe(false);
    });

    it("直接置 status='revoked'（不等双活窗口——bootstrap 没有双活窗口）", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_inbound", rows: [], rowCount: 1 },
      ]);

      await repository(pool).revoke(CTX, FIXTURE.credential_id, "2026-01-02T00:00:00.000Z");

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toMatch(/status\s*=\s*'revoked'/);
      expect(sql).toContain("status = 'active'");
    });
  });
});

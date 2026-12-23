/**
 * 出向凭证仓储（PostgreSQL 实现）测试。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `agent_credentials_outbound`；
 *   - `docs/security/secrets-config.md` §4.3（两张凭证表）、§5（轮换）；
 *   - 规则 ES-54（禁 `SELECT *`）、ES-56（每条查询带 `tenant_id`）。
 *
 * 用例编号：TC-CRED-OUT-REPO-1 ~ TC-CRED-OUT-REPO-6。
 * TC-CRED-OUT-REPO-3（`listByAgent`）**已废弃**——列表改走跨方向的凭证目录，
 * 替代编号 TC-CRED-DIR-REPO-2（CT-18：编号保留不回收）。
 */

import type { Pool } from "pg";

import { PostgresOutboundCredentialRepository } from "../../src/infrastructure/credentials/postgres-outbound-credential.repository";
import type { OutboundCredentialRecord } from "../../src/application/credentials/outbound-credential.repository";
import { FakePool, FIXTURE, requestContext } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

function repository(pool: FakePool): PostgresOutboundCredentialRepository {
  return new PostgresOutboundCredentialRepository(asPool(pool));
}

function record(overrides: Partial<OutboundCredentialRecord> = {}): OutboundCredentialRecord {
  return {
    credential_id: FIXTURE.credential_id,
    agent_id: FIXTURE.agent_id,
    type: "api_key",
    secret_ref: `secret://tenant/${FIXTURE.tenant_id}/credential/${FIXTURE.credential_id}`,
    ciphertext: Buffer.from("sealed", "utf8"),
    kek_id: "kek-test",
    key_prefix: "sk_test_ab12",
    status: "active",
    expires_at: undefined,
    last_used_at: undefined,
    revoked_at: undefined,
    rotated_from: undefined,
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** 一行数据库记录（时间列是 `Date`）。 */
const ROW = {
  id: FIXTURE.credential_id,
  agent_id: FIXTURE.agent_id,
  type: "api_key",
  secret_ref: `secret://tenant/${FIXTURE.tenant_id}/credential/${FIXTURE.credential_id}`,
  ciphertext: Buffer.from("sealed", "utf8"),
  kek_id: "kek-test",
  key_prefix: "sk_test_ab12",
  status: "active",
  expires_at: new Date("2027-01-01T00:00:00.000Z"),
  last_used_at: null,
  revoked_at: null,
  rotated_from: null,
  created_at: new Date("2026-01-01T00:00:00.000Z"),
};

describe("PostgresOutboundCredentialRepository", () => {
  describe("TC-CRED-OUT-REPO-1 租户隔离与 SQL 纪律", () => {
    it("每条 SELECT / UPDATE 都带 tenant_id 条件（ES-56）", async () => {
      const pool = new FakePool();

      await repository(pool).findById(CTX, FIXTURE.agent_id, FIXTURE.credential_id);
      await repository(pool).insert(CTX, record());
      await repository(pool).revoke(
        CTX,
        FIXTURE.agent_id,
        FIXTURE.credential_id,
        "2026-01-02T00:00:00.000Z",
      );

      const statements = pool
        .businessQueries()
        .filter((query) => /^\s*(SELECT|UPDATE|DELETE)/i.test(query.sql));
      expect(statements.length).toBeGreaterThan(0);
      for (const query of statements) {
        expect(query.sql).toMatch(/tenant_id\s*=\s*\$/i);
      }
    });

    it("INSERT 的列清单含 tenant_id，且写入的值取自请求上下文", async () => {
      const pool = new FakePool();

      await repository(pool).insert(CTX, record());

      const insert = pool.businessQueries()[0];
      expect(insert?.sql).toContain("tenant_id");
      expect(insert?.params).toContainEqual(FIXTURE.tenant_id);
    });

    it("没有 SELECT *（ES-54）", async () => {
      const pool = new FakePool();

      await repository(pool).findById(CTX, FIXTURE.agent_id, FIXTURE.credential_id);

      const sql = pool
        .businessQueries()
        .map((query) => query.sql)
        .join("\n");
      expect(sql).not.toContain("SELECT *");
    });
  });

  describe("TC-CRED-OUT-REPO-2 findById", () => {
    it("命中行 → 映射成只读投影，NULL 时间列归一为 undefined", async () => {
      const pool = new FakePool([{ contains: "FROM agent_credentials_outbound", rows: [ROW] }]);

      const found = await repository(pool).findById(CTX, FIXTURE.agent_id, FIXTURE.credential_id);

      expect(found).toEqual({
        credential_id: FIXTURE.credential_id,
        agent_id: FIXTURE.agent_id,
        type: "api_key",
        secret_ref: ROW.secret_ref,
        ciphertext: Buffer.from("sealed", "utf8"),
        kek_id: "kek-test",
        key_prefix: "sk_test_ab12",
        status: "active",
        expires_at: "2027-01-01T00:00:00.000Z",
        last_used_at: undefined,
        revoked_at: undefined,
        rotated_from: undefined,
        created_at: "2026-01-01T00:00:00.000Z",
      });
    });

    it("查不到 → null", async () => {
      const pool = new FakePool();

      const found = await repository(pool).findById(CTX, FIXTURE.agent_id, FIXTURE.credential_id);

      expect(found).toBeNull();
    });

    it("查询同时按 agent_id 限定（凭证不能跨智能体取）", async () => {
      const pool = new FakePool();

      await repository(pool).findById(CTX, FIXTURE.agent_id, FIXTURE.credential_id);

      expect(pool.businessQueries()[0]?.sql).toContain("agent_id");
    });
  });

  // TC-CRED-OUT-REPO-3（原"出向仓储 listByAgent"）**已废弃**：
  // 列表改为跨方向统一，走凭证目录（UNION 读模型）。
  // 替代编号：TC-CRED-DIR-REPO-2（UNION ALL + 全局 LIMIT/OFFSET/COUNT）。
  // 按 CT-18，编号保留不回收，只标注废弃与替代。

  describe("TC-CRED-OUT-REPO-4 insert", () => {
    it("写入密文与 kek_id，但不写明文（表里根本没有明文列）", async () => {
      const pool = new FakePool();

      await repository(pool).insert(CTX, record());

      const insert = pool.businessQueries()[0];
      expect(insert?.sql).toContain("INSERT INTO agent_credentials_outbound");
      expect(insert?.sql).toContain("ciphertext");
      expect(insert?.sql).toContain("kek_id");
      expect(insert?.sql).not.toContain("plaintext");
      expect(insert?.params).toContainEqual(Buffer.from("sealed", "utf8"));
      expect(insert?.params).toContainEqual("kek-test");
    });

    it("created_by 取自请求上下文的 subject", async () => {
      const pool = new FakePool();

      await repository(pool).insert(CTX, record());

      expect(pool.businessQueries()[0]?.params).toContainEqual(FIXTURE.subject);
    });
  });

  describe("TC-CRED-OUT-REPO-5 rotate", () => {
    it("先作废旧凭证、再插入新凭证，且两步在**同一事务**里", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_outbound", rows: [], rowCount: 1 },
      ]);

      const applied = await repository(pool).rotate(CTX, {
        agent_id: FIXTURE.agent_id,
        credential_id: FIXTURE.credential_id,
        replacement: record({
          credential_id: "cred_2K8QF3M5T7X9B1C3D5F7H9J2M4",
          rotated_from: FIXTURE.credential_id,
        }),
      });

      expect(applied).toBe(true);
      const sql = pool.businessQueries().map((query) => query.sql);
      expect(sql[0]).toContain("UPDATE agent_credentials_outbound");
      expect(sql[1]).toContain("INSERT INTO agent_credentials_outbound");
      // 事务控制语句存在 ⇒ 两步在同一事务里。
      const all = pool.recorded.map((query) => query.sql);
      expect(all).toContain("BEGIN");
      expect(all).toContain("COMMIT");
    });

    it("旧凭证的 UPDATE 带 status='active' 乐观锁条件", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_outbound", rows: [], rowCount: 1 },
      ]);

      await repository(pool).rotate(CTX, {
        agent_id: FIXTURE.agent_id,
        credential_id: FIXTURE.credential_id,
        replacement: record({ credential_id: "cred_2K8QF3M5T7X9B1C3D5F7H9J2M4" }),
      });

      expect(pool.businessQueries()[0]?.sql).toContain("status = 'active'");
    });

    it("乐观锁未命中（影响 0 行）→ 返回 false 且**不插入**新凭证", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_outbound", rows: [], rowCount: 0 },
      ]);

      const applied = await repository(pool).rotate(CTX, {
        agent_id: FIXTURE.agent_id,
        credential_id: FIXTURE.credential_id,
        replacement: record({ credential_id: "cred_2K8QF3M5T7X9B1C3D5F7H9J2M4" }),
      });

      expect(applied).toBe(false);
      const sql = pool
        .businessQueries()
        .map((query) => query.sql)
        .join("\n");
      expect(sql).not.toContain("INSERT INTO agent_credentials_outbound");
    });
  });

  describe("TC-CRED-OUT-REPO-6 revoke", () => {
    it("影响 1 行 → true", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_outbound", rows: [], rowCount: 1 },
      ]);

      const applied = await repository(pool).revoke(
        CTX,
        FIXTURE.agent_id,
        FIXTURE.credential_id,
        "2026-01-02T00:00:00.000Z",
      );

      expect(applied).toBe(true);
    });

    it("影响 0 行（已被吊销）→ false（幂等命中由用例层判定）", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_outbound", rows: [], rowCount: 0 },
      ]);

      const applied = await repository(pool).revoke(
        CTX,
        FIXTURE.agent_id,
        FIXTURE.credential_id,
        "2026-01-02T00:00:00.000Z",
      );

      expect(applied).toBe(false);
    });
  });
});

/**
 * 入向凭证仓储（PostgreSQL 实现）测试。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `agent_credentials_inbound`；
 *   - `docs/security/auth-security.md` §5（Agent Key 生命周期）、§8（轮换与双活窗口）；
 *   - `docs/security/secrets-config.md` §4.3（两张凭证表）、§5（轮换）；
 *   - 规则 ES-54（禁 `SELECT *`）、ES-56（每条查询带 `tenant_id`）；
 *   - 规则 AS-14（argon2id + pepper 落 `key_hash` / `key_lookup`）。
 *
 * 用例编号：TC-CRED-IN-REPO-1 ~ TC-CRED-IN-REPO-6。
 */

import type { Pool } from "pg";

import type { InboundCredentialRecord } from "../../src/application/credentials/inbound-credential.repository";
import { PostgresInboundCredentialRepository } from "../../src/infrastructure/credentials/postgres-inbound-credential.repository";
import { FakePool, FIXTURE, requestContext } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

function repository(pool: FakePool): PostgresInboundCredentialRepository {
  return new PostgresInboundCredentialRepository(asPool(pool));
}

function record(overrides: Partial<InboundCredentialRecord> = {}): InboundCredentialRecord {
  return {
    credential_id: FIXTURE.credential_id,
    agent_id: FIXTURE.agent_id,
    type: "api_key",
    scope: "agent",
    key_hash: "$argon2id$v=19$m=65536,t=3,p=1$fake$fake",
    key_lookup: "a".repeat(64),
    key_prefix: "ak_test_ab12",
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
  scope: "agent",
  key_hash: "$argon2id$v=19$m=65536,t=3,p=1$fake$fake",
  key_lookup: "a".repeat(64),
  key_prefix: "ak_test_ab12",
  status: "active",
  expires_at: new Date("2027-01-01T00:00:00.000Z"),
  last_used_at: null,
  revoked_at: null,
  rotated_from: null,
  created_at: new Date("2026-01-01T00:00:00.000Z"),
};

describe("PostgresInboundCredentialRepository", () => {
  describe("TC-CRED-IN-REPO-1 租户隔离与 SQL 纪律", () => {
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

      expect(
        pool
          .businessQueries()
          .map((query) => query.sql)
          .join("\n"),
      ).not.toContain("SELECT *");
    });
  });

  describe("TC-CRED-IN-REPO-2 findById", () => {
    it("命中行 → 映射成只读投影，NULL 时间列归一为 undefined", async () => {
      const pool = new FakePool([{ contains: "FROM agent_credentials_inbound", rows: [ROW] }]);

      const found = await repository(pool).findById(CTX, FIXTURE.agent_id, FIXTURE.credential_id);

      expect(found).toEqual({
        credential_id: FIXTURE.credential_id,
        agent_id: FIXTURE.agent_id,
        type: "api_key",
        scope: "agent",
        key_hash: ROW.key_hash,
        key_lookup: ROW.key_lookup,
        key_prefix: "ak_test_ab12",
        status: "active",
        expires_at: "2027-01-01T00:00:00.000Z",
        last_used_at: undefined,
        revoked_at: undefined,
        rotated_from: undefined,
        created_at: "2026-01-01T00:00:00.000Z",
      });
    });

    it("查不到 → null（不得当成异常）", async () => {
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

  describe("TC-CRED-IN-REPO-3 insert", () => {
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

    it("created_by 取自请求上下文的 subject", async () => {
      const pool = new FakePool();

      await repository(pool).insert(CTX, record());

      expect(pool.businessQueries()[0]?.params).toContainEqual(FIXTURE.subject);
    });
  });

  describe("TC-CRED-IN-REPO-4 rotate 的双活窗口", () => {
    it("缩短旧凭证的 expires_at，但**不改**它的 status（旧凭证仍在窗口内有效）", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_inbound", rows: [], rowCount: 1 },
      ]);

      await repository(pool).rotate(CTX, {
        agent_id: FIXTURE.agent_id,
        credential_id: FIXTURE.credential_id,
        replacement: record({
          credential_id: "cred_2K8QF3M5T7X9B1C3D5F7H9J2M4",
          rotated_from: FIXTURE.credential_id,
        }),
        old_expires_at: "2026-01-01T00:01:00.000Z",
      });

      const update = pool.businessQueries()[0];
      expect(update?.sql).toContain("UPDATE agent_credentials_inbound");
      expect(update?.sql).toContain("expires_at");
      expect(update?.sql).not.toMatch(/status\s*=\s*'revoked'/);
      expect(update?.params).toContainEqual("2026-01-01T00:01:00.000Z");
    });

    it("旧凭证的 UPDATE 带 status='active' 乐观锁条件", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_inbound", rows: [], rowCount: 1 },
      ]);

      await repository(pool).rotate(CTX, {
        agent_id: FIXTURE.agent_id,
        credential_id: FIXTURE.credential_id,
        replacement: record({ credential_id: "cred_2K8QF3M5T7X9B1C3D5F7H9J2M4" }),
        old_expires_at: "2026-01-01T00:01:00.000Z",
      });

      expect(pool.businessQueries()[0]?.sql).toContain("status = 'active'");
    });

    it("缩短 expires_at 与插入新凭证在**同一事务**里", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_inbound", rows: [], rowCount: 1 },
      ]);

      const applied = await repository(pool).rotate(CTX, {
        agent_id: FIXTURE.agent_id,
        credential_id: FIXTURE.credential_id,
        replacement: record({
          credential_id: "cred_2K8QF3M5T7X9B1C3D5F7H9J2M4",
          rotated_from: FIXTURE.credential_id,
        }),
        old_expires_at: "2026-01-01T00:01:00.000Z",
      });

      expect(applied).toBe(true);
      const sql = pool.businessQueries().map((query) => query.sql);
      expect(sql[0]).toContain("UPDATE agent_credentials_inbound");
      expect(sql[1]).toContain("INSERT INTO agent_credentials_inbound");
      const all = pool.recorded.map((query) => query.sql);
      expect(all).toContain("BEGIN");
      expect(all).toContain("COMMIT");
    });

    it("乐观锁未命中（影响 0 行）→ 返回 false 且**不插入**新凭证", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_inbound", rows: [], rowCount: 0 },
      ]);

      const applied = await repository(pool).rotate(CTX, {
        agent_id: FIXTURE.agent_id,
        credential_id: FIXTURE.credential_id,
        replacement: record({ credential_id: "cred_2K8QF3M5T7X9B1C3D5F7H9J2M4" }),
        old_expires_at: "2026-01-01T00:01:00.000Z",
      });

      expect(applied).toBe(false);
      expect(
        pool
          .businessQueries()
          .map((query) => query.sql)
          .join("\n"),
      ).not.toContain("INSERT INTO agent_credentials_inbound");
    });
  });

  describe("TC-CRED-IN-REPO-5 revoke", () => {
    it("影响 1 行 → true", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_inbound", rows: [], rowCount: 1 },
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
        { contains: "UPDATE agent_credentials_inbound", rows: [], rowCount: 0 },
      ]);

      const applied = await repository(pool).revoke(
        CTX,
        FIXTURE.agent_id,
        FIXTURE.credential_id,
        "2026-01-02T00:00:00.000Z",
      );

      expect(applied).toBe(false);
    });

    it("吊销带 tenant_id 与 agent_id 条件", async () => {
      const pool = new FakePool([
        { contains: "UPDATE agent_credentials_inbound", rows: [], rowCount: 1 },
      ]);

      await repository(pool).revoke(
        CTX,
        FIXTURE.agent_id,
        FIXTURE.credential_id,
        "2026-01-02T00:00:00.000Z",
      );

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toMatch(/tenant_id\s*=\s*\$/i);
      expect(sql).toContain("agent_id");
    });
  });

  describe("TC-CRED-IN-REPO-6 反查路径的租户例外不被绕过", () => {
    it("仓储的每条查询都带 tenant_id——反查例外只属于认证链路的专用端口", async () => {
      const pool = new FakePool();

      await repository(pool).findById(CTX, FIXTURE.agent_id, FIXTURE.credential_id);

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).not.toContain("app.key_lookup");
    });
  });
});

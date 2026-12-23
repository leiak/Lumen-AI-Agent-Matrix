/**
 * 心跳间隔来源（PostgreSQL 实现）测试。
 *
 * 契约依据：
 *   - `docs/contracts/agent-manifest.md`（`health.heartbeat_interval_sec`）；
 *   - `docs/data/database-ddl.sql` 的 `agents.latest_active_version_id`
 *     与 `agent_versions.manifest`（唯一真源，C-49）；
 *   - 规则 AS-21（双活窗口 = 倍数 × `heartbeat_interval_sec`）。
 *
 * ## 为什么心跳间隔取自"当前活跃版本"
 *
 * 智能体可能有多个版本，每个版本的 Manifest 可以声明不同的心跳间隔。
 * 双活窗口要保护的是**正在跑的那个版本**的心跳，所以取
 * `agents.latest_active_version_id` 指向的版本的 Manifest。
 *
 * 用例编号：TC-CRED-HB-1 ~ TC-CRED-HB-3。
 */

import type { Pool } from "pg";

import { PostgresAgentHeartbeatSource } from "../../src/infrastructure/credentials/postgres-agent-heartbeat-source";
import { FakePool, FIXTURE, requestContext } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

function source(pool: FakePool): PostgresAgentHeartbeatSource {
  return new PostgresAgentHeartbeatSource(asPool(pool));
}

describe("PostgresAgentHeartbeatSource", () => {
  describe("TC-CRED-HB-1 取值", () => {
    it("从当前活跃版本的 Manifest 里取 heartbeat_interval_sec", async () => {
      const pool = new FakePool([
        { contains: "agent_versions", rows: [{ heartbeat_interval_sec: "30" }] },
      ]);

      const interval = await source(pool).resolveHeartbeatIntervalSec(CTX, FIXTURE.agent_id);

      expect(interval).toBe(30);
    });

    it("取不到行（没有活跃版本）→ null", async () => {
      const pool = new FakePool();

      const interval = await source(pool).resolveHeartbeatIntervalSec(CTX, FIXTURE.agent_id);

      expect(interval).toBeNull();
    });

    it("Manifest 里没有这个字段（NULL）→ null", async () => {
      const pool = new FakePool([
        { contains: "agent_versions", rows: [{ heartbeat_interval_sec: null }] },
      ]);

      const interval = await source(pool).resolveHeartbeatIntervalSec(CTX, FIXTURE.agent_id);

      expect(interval).toBeNull();
    });
  });

  describe("TC-CRED-HB-2 非法值不硬解", () => {
    it("值不是合法整数 → null（fail-closed：窗口退化为 0，而不是崩掉轮换）", async () => {
      const pool = new FakePool([
        { contains: "agent_versions", rows: [{ heartbeat_interval_sec: "abc" }] },
      ]);

      const interval = await source(pool).resolveHeartbeatIntervalSec(CTX, FIXTURE.agent_id);

      expect(interval).toBeNull();
    });

    it("值是非正整数 → null", async () => {
      const pool = new FakePool([
        { contains: "agent_versions", rows: [{ heartbeat_interval_sec: "0" }] },
      ]);

      const interval = await source(pool).resolveHeartbeatIntervalSec(CTX, FIXTURE.agent_id);

      expect(interval).toBeNull();
    });
  });

  describe("TC-CRED-HB-3 SQL 纪律", () => {
    it("查询带 tenant_id 条件（ES-56），且走的是 agents → agent_versions 的关联", async () => {
      const pool = new FakePool();

      await source(pool).resolveHeartbeatIntervalSec(CTX, FIXTURE.agent_id);

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toMatch(/tenant_id\s*=\s*\$/i);
      expect(sql).toContain("latest_active_version_id");
      expect(sql).toContain("heartbeat_interval_sec");
      expect(sql).not.toContain("SELECT *");
    });
  });
});

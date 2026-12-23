/**
 * 探测目标仓储的 SQL 纪律测试（用假连接池驱动）。
 *
 * 覆盖的契约：
 *   - ES-56（每条 SQL 都显式带 `tenant_id` 条件）、ES-54（禁止 `SELECT *`）；
 *   - `docs/contracts/health-heartbeat.md` §6（探测周期由 Manifest 的
 *     `health.heartbeat_interval_sec` 决定）、§2.4（`probe` 是平台内部周期任务）；
 *   - `docs/data/database-ddl.sql`（`agent_instances` / `agent_deployments` /
 *     `agent_versions` / `agent_health_evidence` 四张表）；
 *   - `docs/conflict-ledger.md` 的 **C-49**（manifest 是唯一真源）、
 *     **C-64**（RLS 静默过滤）、**C-08**（探测只写证据）。
 *
 * 用例编号：TC-HEALTH-REPO-8 ~ TC-HEALTH-REPO-10。
 */

import type { Pool } from "pg";

import { PostgresProbeTargetRepository } from "../../src/infrastructure/postgres-probe-target.repository";
import { FIXTURE, FakePool, requestContext, setConfigCalls } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/** 一条"实例 + 部署期望态 + Manifest 参数 + 最近探测证据"的行形状。 */
function targetRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    instance_id: FIXTURE.instance_id,
    agent_id: FIXTURE.agent_id,
    deployment_id: FIXTURE.deployment_id,
    deployment_status: "enabled",
    manually_offlined: false,
    base_url: "https://agent.example.com",
    health_path: "/health",
    heartbeat_interval_sec: 30,
    last_probe_at: new Date("2026-12-16T09:59:00.000Z"),
    consecutive_fail: 2,
    ...overrides,
  };
}

describe("PostgresProbeTargetRepository —— 探测目标读路径", () => {
  describe("TC-HEALTH-REPO-8 读路径带租户条件", () => {
    it("查实例并带 tenant_id", async () => {
      const pool = new FakePool([{ contains: "FROM agent_instances", rows: [targetRow()] }]);
      const repository = new PostgresProbeTargetRepository(asPool(pool));

      const records = await repository.listProbeTargets(CTX);

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("FROM agent_instances");
      expect(query?.sql).toContain("tenant_id = $1");
      expect(query?.params).toEqual([FIXTURE.tenant_id]);
      expect(records).toHaveLength(1);
      expect(records[0]?.instance_id).toBe(FIXTURE.instance_id);
      expect(records[0]?.agent_id).toBe(FIXTURE.agent_id);
      expect(records[0]?.deployment_id).toBe(FIXTURE.deployment_id);
      expect(records[0]?.deployment_status).toBe("enabled");
      expect(records[0]?.manually_offlined).toBe(false);
    });

    it("探测地址与心跳周期来自 Manifest（join agent_versions，C-49）", async () => {
      const pool = new FakePool([{ contains: "FROM agent_instances", rows: [targetRow()] }]);
      const repository = new PostgresProbeTargetRepository(asPool(pool));

      const records = await repository.listProbeTargets(CTX);

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("agent_versions");
      expect(sql).toContain("manifest->'runtime'->>'base_url'");
      expect(sql).toContain("manifest->'runtime'->>'health_path'");
      expect(sql).toContain("manifest->'health'->>'heartbeat_interval_sec'");
      expect(records[0]?.base_url).toBe("https://agent.example.com");
      expect(records[0]?.health_path).toBe("/health");
      expect(records[0]?.heartbeat_interval_sec).toBe(30);
    });

    it("最近一次探测证据（created_at / consecutive_fail）被取回", async () => {
      const pool = new FakePool([{ contains: "FROM agent_instances", rows: [targetRow()] }]);
      const repository = new PostgresProbeTargetRepository(asPool(pool));

      const records = await repository.listProbeTargets(CTX);

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("agent_health_evidence");
      expect(sql).toContain("source = 'probe'");
      expect(records[0]?.last_probe_at).toEqual(new Date("2026-12-16T09:59:00.000Z"));
      expect(records[0]?.consecutive_fail).toBe(2);
    });

    it("事务里设了租户上下文（FORCE ROW LEVEL SECURITY 下必需）", async () => {
      const pool = new FakePool([{ contains: "FROM agent_instances", rows: [targetRow()] }]);
      const repository = new PostgresProbeTargetRepository(asPool(pool));

      await repository.listProbeTargets(CTX);

      const configs = setConfigCalls(pool);
      expect(configs.find((config) => config.name === "app.tenant_id")?.value).toBe(
        FIXTURE.tenant_id,
      );
    });

    it("读路径不得出现 SELECT *（ES-54）", async () => {
      const pool = new FakePool([{ contains: "FROM agent_instances", rows: [targetRow()] }]);
      const repository = new PostgresProbeTargetRepository(asPool(pool));

      await repository.listProbeTargets(CTX);

      expect(pool.businessQueries()[0]?.sql).not.toContain("SELECT *");
    });

    it("不得在读路径里写观测态（探测只写证据，C-08）", async () => {
      const pool = new FakePool([{ contains: "FROM agent_instances", rows: [targetRow()] }]);
      const repository = new PostgresProbeTargetRepository(asPool(pool));

      await repository.listProbeTargets(CTX);

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).not.toContain("UPDATE");
      expect(sql).not.toContain("INSERT");
    });
  });

  describe("TC-HEALTH-REPO-9 空值与边界", () => {
    it("从未探测过 → last_probe_at 为 null、连续失败计数为 0", async () => {
      const pool = new FakePool([
        {
          contains: "FROM agent_instances",
          rows: [targetRow({ last_probe_at: null, consecutive_fail: 0 })],
        },
      ]);
      const repository = new PostgresProbeTargetRepository(asPool(pool));

      const records = await repository.listProbeTargets(CTX);

      expect(records[0]?.last_probe_at).toBeNull();
      expect(records[0]?.consecutive_fail).toBe(0);
    });

    it("期望态缺失 → deployment_status 为 null（不参与探测）", async () => {
      const pool = new FakePool([
        {
          contains: "FROM agent_instances",
          rows: [targetRow({ deployment_status: null, deployment_id: null })],
        },
      ]);
      const repository = new PostgresProbeTargetRepository(asPool(pool));

      const records = await repository.listProbeTargets(CTX);

      expect(records[0]?.deployment_status).toBeNull();
      expect(records[0]?.deployment_id).toBeUndefined();
    });

    it("没有 Manifest 参数 → base_url / health_path 为空串，心跳周期为 null", async () => {
      const pool = new FakePool([
        {
          contains: "FROM agent_instances",
          rows: [targetRow({ base_url: null, health_path: null, heartbeat_interval_sec: null })],
        },
      ]);
      const repository = new PostgresProbeTargetRepository(asPool(pool));

      const records = await repository.listProbeTargets(CTX);

      expect(records[0]?.base_url).toBe("");
      expect(records[0]?.health_path).toBe("");
      expect(records[0]?.heartbeat_interval_sec).toBeNull();
    });
  });

  describe("TC-HEALTH-REPO-10 租户边界", () => {
    it("跨租户 → 查不到任何目标（空列表，不是抛错）", async () => {
      const pool = new FakePool([{ contains: "FROM agent_instances", rows: [] }]);
      const repository = new PostgresProbeTargetRepository(asPool(pool));

      expect(await repository.listProbeTargets(CTX)).toEqual([]);
    });

    it("证据子查询也带 tenant_id（join 目标不带租户条件仍会漏出跨租户行）", async () => {
      const pool = new FakePool([{ contains: "FROM agent_instances", rows: [targetRow()] }]);
      const repository = new PostgresProbeTargetRepository(asPool(pool));

      await repository.listProbeTargets(CTX);

      const sql = pool.businessQueries()[0]?.sql ?? "";
      const lateral = sql.slice(sql.indexOf("LEFT JOIN LATERAL"), sql.indexOf("WHERE i.tenant_id"));
      expect(lateral).toContain("e.tenant_id = i.tenant_id");
      expect(lateral).toContain("e.instance_id = i.id");
    });
  });
});

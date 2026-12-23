/**
 * 观测态仓储的 SQL 纪律测试（用假连接池驱动）。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id` 条件；
 *   - ES-54：禁止 `SELECT *`；
 *   - `docs/engineering/testing/contract-testing.md` §11.7.3（`TC-HEALTH-REPO-*`）；
 *   - `docs/domain/state-machines.md` §4.1（证据表）、`docs/contracts/health-heartbeat.md` §2.5；
 *   - 冲突裁决 **C-64**（RLS 静默过滤：跨租户命中 0 行**不等于**越权）、
 *   **C-84**（人工下线是状态位）、**C-93**（实例归属校验统一报 `40009`）。
 *
 * 用例编号：TC-HEALTH-REPO-1 ~ TC-HEALTH-REPO-6。
 */

import type { Pool } from "pg";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import { PostgresAgentInstanceRepository } from "../../src/infrastructure/postgres-agent-instance.repository";
import { PostgresHealthEvidenceRepository } from "../../src/infrastructure/postgres-health-evidence.repository";
import type { ObservedStatus } from "../../src/domain/health-evaluator";
import { FakePool, FIXTURE, requestContext, setConfigCalls } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/** 一条 `agent_instances` 的行形状（与仓储的列清单一一对应）。 */
function instanceRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: FIXTURE.instance_id,
    tenant_id: FIXTURE.tenant_id,
    agent_id: FIXTURE.agent_id,
    deployment_id: FIXTURE.deployment_id,
    deployment_status: "enabled",
    health_status: "unknown",
    manually_offlined: false,
    last_heartbeat_at: null,
    last_status_report_at: null,
    heartbeat_interval_sec: 30,
    offline_timeout_sec: 90,
    ...overrides,
  };
}

describe("PostgresHealthEvidenceRepository —— 证据写入", () => {
  describe("TC-HEALTH-REPO-1 证据插入带租户条件", () => {
    it("INSERT 的第一个参数就是 ctx.tenant_id（R-05）", async () => {
      const pool = new FakePool();
      const repository = new PostgresHealthEvidenceRepository(asPool(pool));

      await repository.insert(CTX, {
        agent_id: FIXTURE.agent_id,
        instance_id: FIXTURE.instance_id,
        deployment_id: FIXTURE.deployment_id,
        source: "heartbeat",
        observed_status: "healthy",
        observed_at: new Date("2026-12-16T10:00:00.000Z"),
        consecutive_fail: 0,
        detail: { reason: "ok" },
      });

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("INSERT INTO agent_health_evidence");
      expect(query?.sql).toContain("tenant_id");
      expect(query?.params[0]).toBe(FIXTURE.tenant_id);
    });

    it("事务里设了租户上下文（FORCE ROW LEVEL SECURITY 下必需）", async () => {
      const pool = new FakePool();
      const repository = new PostgresHealthEvidenceRepository(asPool(pool));

      await repository.insert(CTX, {
        agent_id: FIXTURE.agent_id,
        instance_id: FIXTURE.instance_id,
        deployment_id: FIXTURE.deployment_id,
        source: "heartbeat",
        observed_status: "healthy",
        observed_at: new Date("2026-12-16T10:00:00.000Z"),
        consecutive_fail: 0,
        detail: undefined,
      });

      const configs = setConfigCalls(pool);
      expect(configs.find((config) => config.name === "app.tenant_id")?.value).toBe(
        FIXTURE.tenant_id,
      );
    });

    it("detail 为空时落成 '{}'，而不是 NULL（DDL 是 NOT NULL DEFAULT '{}'）", async () => {
      const pool = new FakePool();
      const repository = new PostgresHealthEvidenceRepository(asPool(pool));

      await repository.insert(CTX, {
        agent_id: FIXTURE.agent_id,
        instance_id: FIXTURE.instance_id,
        deployment_id: undefined,
        source: "status_report",
        observed_status: "degraded",
        observed_at: new Date("2026-12-16T10:00:00.000Z"),
        consecutive_fail: 0,
        detail: undefined,
      });

      const query = pool.businessQueries()[0];
      expect(query?.params[query.params.length - 1]).toBe("{}");
      // 实例没有绑定部署时落 NULL，而不是空串。
      expect(query?.params[3]).toBeNull();
    });
  });

  describe("TC-HEALTH-REPO-2 证据状态闭集", () => {
    it("observed_status 为 unknown → 拒绝写入（不把 PG 的 CHECK 报错抛给接口层）", async () => {
      const pool = new FakePool();
      const repository = new PostgresHealthEvidenceRepository(asPool(pool));

      const error = await repository
        .insert(CTX, {
          agent_id: FIXTURE.agent_id,
          instance_id: FIXTURE.instance_id,
          deployment_id: FIXTURE.deployment_id,
          source: "heartbeat",
          // 运行时越界：TypeScript 的闭集拦不住来自 JSON 边界的值。
          observed_status: "unknown" as ObservedStatus,
          observed_at: new Date("2026-12-16T10:00:00.000Z"),
          consecutive_fail: 0,
          detail: undefined,
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(pool.businessQueries()).toHaveLength(0);
    });

    it("四个合法状态照常写入", async () => {
      const pool = new FakePool();
      const repository = new PostgresHealthEvidenceRepository(asPool(pool));

      for (const status of ["healthy", "degraded", "unhealthy", "unreachable"] as const) {
        await repository.insert(CTX, {
          agent_id: FIXTURE.agent_id,
          instance_id: FIXTURE.instance_id,
          deployment_id: FIXTURE.deployment_id,
          source: "heartbeat",
          observed_status: status,
          observed_at: new Date("2026-12-16T10:00:00.000Z"),
          consecutive_fail: 0,
          detail: undefined,
        });
      }

      expect(pool.businessQueries()).toHaveLength(4);
    });
  });

  describe("TC-HEALTH-REPO-5 证据快照读路径", () => {
    it("按 (tenant_id, instance_id) 取每种来源的最近一条", async () => {
      const pool = new FakePool([
        {
          contains: "FROM agent_health_evidence",
          rows: [
            {
              source: "heartbeat",
              observed_status: "healthy",
              created_at: new Date("2026-12-16T10:00:00.000Z"),
              observed_at: new Date("2026-12-16T09:59:58.000Z"),
              consecutive_fail: 0,
            },
          ],
        },
      ]);
      const repository = new PostgresHealthEvidenceRepository(asPool(pool));

      const snapshot = await repository.findLatestPerSource(CTX, FIXTURE.instance_id);

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("tenant_id = $1");
      expect(query?.params).toEqual([FIXTURE.tenant_id, FIXTURE.instance_id]);
      expect(snapshot.heartbeat?.observed_status).toBe("healthy");
      expect(snapshot.status_report).toBeNull();
      expect(snapshot.probe).toBeNull();
    });
  });
});

describe("PostgresAgentInstanceRepository —— 实例读写", () => {
  describe("TC-HEALTH-REPO-3 观测态更新带租户条件", () => {
    it("UPDATE 同时带 tenant_id 与 instance_id（R-05）", async () => {
      const pool = new FakePool();
      const repository = new PostgresAgentInstanceRepository(asPool(pool));

      await repository.updateHealthStatus(CTX, FIXTURE.instance_id, "unhealthy");

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("UPDATE agent_instances");
      expect(query?.sql).toContain("tenant_id = $1");
      expect(query?.sql).toContain("id = $2");
      expect(query?.params).toEqual([FIXTURE.tenant_id, FIXTURE.instance_id, "unhealthy"]);
    });

    it("刷新心跳时间戳**不改**观测态（SQL 里不得出现 health_status）", async () => {
      const pool = new FakePool();
      const repository = new PostgresAgentInstanceRepository(asPool(pool));

      await repository.touchHeartbeat(
        CTX,
        FIXTURE.instance_id,
        new Date("2026-12-16T10:00:00.000Z"),
      );

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("last_heartbeat_at");
      expect(sql).not.toContain("health_status");
    });

    it("刷新状态上报时间戳同样不改观测态", async () => {
      const pool = new FakePool();
      const repository = new PostgresAgentInstanceRepository(asPool(pool));

      await repository.touchStatusReport(
        CTX,
        FIXTURE.instance_id,
        new Date("2026-12-16T10:00:00.000Z"),
      );

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("last_status_report_at");
      expect(sql).not.toContain("health_status");
    });
  });

  describe("TC-HEALTH-REPO-4 人工下线更新带条件", () => {
    it("UPDATE 同时带 tenant_id 与 agent_id（R-05）", async () => {
      const pool = new FakePool();
      const repository = new PostgresAgentInstanceRepository(asPool(pool));

      await repository.setManuallyOfflined(CTX, FIXTURE.agent_id, true);

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("manually_offlined");
      expect(query?.sql).toContain("tenant_id = $1");
      expect(query?.sql).toContain("agent_id = $2");
      expect(query?.params).toEqual([FIXTURE.tenant_id, FIXTURE.agent_id, true]);
    });

    it("跨租户命中 0 行 → 静默不报错（C-64：0 行不等于越权）", async () => {
      const pool = new FakePool([{ contains: "UPDATE agent_instances", rows: [], rowCount: 0 }]);
      const repository = new PostgresAgentInstanceRepository(asPool(pool));

      await expect(
        repository.setManuallyOfflined(CTX, FIXTURE.agent_id, true),
      ).resolves.toBeUndefined();
    });
  });

  describe("TC-HEALTH-REPO-6 读路径带租户条件并取回期望态", () => {
    it("查实例：带 tenant_id 与 instance_id，映射出期望态与健康参数", async () => {
      const pool = new FakePool([{ contains: "FROM agent_instances", rows: [instanceRow()] }]);
      const repository = new PostgresAgentInstanceRepository(asPool(pool));

      const record = await repository.findByInstance(CTX, FIXTURE.instance_id);

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("tenant_id = $1");
      expect(query?.params).toEqual([FIXTURE.tenant_id, FIXTURE.instance_id]);
      expect(record?.deployment_status).toBe("enabled");
      expect(record?.offline_timeout_sec).toBe(90);
      expect(record?.heartbeat_interval_sec).toBe(30);
    });

    it("查不到 → null（不是抛错）", async () => {
      const pool = new FakePool([{ contains: "FROM agent_instances", rows: [] }]);
      const repository = new PostgresAgentInstanceRepository(asPool(pool));

      expect(await repository.findByInstance(CTX, FIXTURE.instance_id)).toBeNull();
    });

    it("查智能体名下实例：带 tenant_id 与 agent_id", async () => {
      const pool = new FakePool([{ contains: "FROM agent_instances", rows: [instanceRow()] }]);
      const repository = new PostgresAgentInstanceRepository(asPool(pool));

      const records = await repository.findByAgent(CTX, FIXTURE.agent_id);

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("tenant_id = $1");
      expect(query?.sql).toContain("agent_id = $2");
      expect(query?.params).toEqual([FIXTURE.tenant_id, FIXTURE.agent_id]);
      expect(records).toHaveLength(1);
    });

    it("待裁决实例列表：带 tenant_id，且 join 出部署的期望态", async () => {
      const pool = new FakePool([{ contains: "FROM agent_instances", rows: [instanceRow()] }]);
      const repository = new PostgresAgentInstanceRepository(asPool(pool));

      const records = await repository.listEvaluableInstances(CTX);

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("tenant_id = $1");
      expect(query?.sql).toContain("agent_deployments");
      expect(query?.params).toEqual([FIXTURE.tenant_id]);
      expect(records[0]?.deployment_status).toBe("enabled");
    });

    it("读路径不得出现 SELECT *（ES-54）", async () => {
      const pool = new FakePool([{ contains: "FROM agent_instances", rows: [] }]);
      const repository = new PostgresAgentInstanceRepository(asPool(pool));

      await repository.listEvaluableInstances(CTX);

      expect(pool.businessQueries()[0]?.sql).not.toContain("SELECT *");
    });

    it("期望态缺失的实例映射成 null（调用方据此跳过裁决）", async () => {
      const pool = new FakePool([
        {
          contains: "FROM agent_instances",
          rows: [instanceRow({ deployment_id: null, deployment_status: null })],
        },
      ]);
      const repository = new PostgresAgentInstanceRepository(asPool(pool));

      const records = await repository.listEvaluableInstances(CTX);

      expect(records[0]?.deployment_status).toBeNull();
      expect(records[0]?.deployment_id).toBeUndefined();
    });
  });
});

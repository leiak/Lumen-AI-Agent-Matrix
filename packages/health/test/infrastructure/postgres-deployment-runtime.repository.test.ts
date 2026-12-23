/**
 * 部署级派生态仓储的 SQL 纪律测试（用假连接池驱动）。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id` 条件；
 *   - ES-54：禁止 `SELECT *`；
 *   - `docs/domain/state-machines.md` §5（派生态合成表）；
 *   - `docs/contracts/health-heartbeat.md` §8.1 / §8.2；
 *   - 冲突裁决 **C-64**（RLS 静默过滤：跨租户命中 0 行**不等于**越权）、
 *   - **C-91**（合成表真源在状态机 §5）。
 *
 * 用例编号：TC-HEALTH-RT-12 ~ TC-HEALTH-RT-15。
 */

import type { Pool } from "pg";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import { PostgresDeploymentRuntimeRepository } from "../../src/infrastructure/postgres-deployment-runtime.repository";
import type { RuntimeStatus } from "../../src/domain/runtime-status";
import { FIXTURE, FakePool, requestContext, setConfigCalls } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/** 一条 `agent_deployments` + 聚合实例观测态的行形状。 */
function deploymentRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: FIXTURE.deployment_id,
    agent_id: FIXTURE.agent_id,
    status: "enabled",
    runtime_status: "unknown",
    instance_health_statuses: ["healthy"],
    ...overrides,
  };
}

describe("PostgresDeploymentRuntimeRepository —— 派生态读路径", () => {
  describe("TC-HEALTH-RT-12 读路径带租户条件", () => {
    it("查部署：带 tenant_id，join 出实例观测态", async () => {
      const pool = new FakePool([{ contains: "FROM agent_deployments", rows: [deploymentRow()] }]);
      const repository = new PostgresDeploymentRuntimeRepository(asPool(pool));

      const records = await repository.listWithInstanceHealth(CTX);

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("tenant_id = $1");
      expect(query?.params).toEqual([FIXTURE.tenant_id]);
      expect(query?.sql).toContain("agent_instances");
      expect(records).toHaveLength(1);
      expect(records[0]?.deployment_id).toBe(FIXTURE.deployment_id);
      expect(records[0]?.expected_status).toBe("enabled");
      expect(records[0]?.runtime_status).toBe("unknown");
      expect(records[0]?.instance_health_statuses).toEqual(["healthy"]);
    });

    it("事务里设了租户上下文（FORCE ROW LEVEL SECURITY 下必需）", async () => {
      const pool = new FakePool([{ contains: "FROM agent_deployments", rows: [deploymentRow()] }]);
      const repository = new PostgresDeploymentRuntimeRepository(asPool(pool));

      await repository.listWithInstanceHealth(CTX);

      const configs = setConfigCalls(pool);
      expect(configs.find((config) => config.name === "app.tenant_id")?.value).toBe(
        FIXTURE.tenant_id,
      );
    });

    it("读路径不得出现 SELECT *（ES-54）", async () => {
      const pool = new FakePool([{ contains: "FROM agent_deployments", rows: [deploymentRow()] }]);
      const repository = new PostgresDeploymentRuntimeRepository(asPool(pool));

      await repository.listWithInstanceHealth(CTX);

      expect(pool.businessQueries()[0]?.sql).not.toContain("SELECT *");
    });

    it("跨租户 → 查不到任何部署（空列表，不是抛错）", async () => {
      const pool = new FakePool([{ contains: "FROM agent_deployments", rows: [] }]);
      const repository = new PostgresDeploymentRuntimeRepository(asPool(pool));

      expect(await repository.listWithInstanceHealth(CTX)).toEqual([]);
    });
  });

  describe("TC-HEALTH-RT-13 多实例聚合", () => {
    it("一个部署挂多个实例 → 观测态数组原样返回（聚合在领域层）", async () => {
      const pool = new FakePool([
        {
          contains: "FROM agent_deployments",
          rows: [deploymentRow({ instance_health_statuses: ["healthy", "degraded"] })],
        },
      ]);
      const repository = new PostgresDeploymentRuntimeRepository(asPool(pool));

      const records = await repository.listWithInstanceHealth(CTX);

      expect(records[0]?.instance_health_statuses).toEqual(["healthy", "degraded"]);
    });

    it("没有实例的部署 → 观测态空数组（不能漏掉这个部署）", async () => {
      const pool = new FakePool([
        {
          contains: "FROM agent_deployments",
          rows: [deploymentRow({ instance_health_statuses: [] })],
        },
      ]);
      const repository = new PostgresDeploymentRuntimeRepository(asPool(pool));

      const records = await repository.listWithInstanceHealth(CTX);

      expect(records).toHaveLength(1);
      expect(records[0]?.instance_health_statuses).toEqual([]);
    });

    it("期望态不在闭集内 → 该部署不参与派生（合成表里没有它，fail-closed）", async () => {
      const pool = new FakePool([
        {
          contains: "FROM agent_deployments",
          rows: [deploymentRow({ id: "dep_BAD", status: "paused" }), deploymentRow()],
        },
      ]);
      const repository = new PostgresDeploymentRuntimeRepository(asPool(pool));

      const records = await repository.listWithInstanceHealth(CTX);

      expect(records).toHaveLength(1);
      expect(records[0]?.deployment_id).toBe(FIXTURE.deployment_id);
    });

    it("观测态不在闭集内 → 该条被剔除（坏值不得让部署看起来健康）", async () => {
      const pool = new FakePool([
        {
          contains: "FROM agent_deployments",
          rows: [deploymentRow({ instance_health_statuses: ["healthy", "bogus"] })],
        },
      ]);
      const repository = new PostgresDeploymentRuntimeRepository(asPool(pool));

      const records = await repository.listWithInstanceHealth(CTX);

      expect(records[0]?.instance_health_statuses).toEqual(["healthy"]);
    });
  });

  describe("TC-HEALTH-RT-14 写路径带租户条件", () => {
    it("UPDATE 同时带 tenant_id 与 deployment_id（R-05）", async () => {
      const pool = new FakePool();
      const repository = new PostgresDeploymentRuntimeRepository(asPool(pool));

      await repository.updateRuntimeStatus(CTX, FIXTURE.deployment_id, "online");

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("UPDATE agent_deployments");
      expect(query?.sql).toContain("tenant_id = $1");
      expect(query?.sql).toContain("id = $2");
      expect(query?.sql).toContain("runtime_status = $3");
      expect(query?.params).toEqual([FIXTURE.tenant_id, FIXTURE.deployment_id, "online"]);
    });

    it("只写 runtime_status，不得顺手改期望态 status", async () => {
      const pool = new FakePool();
      const repository = new PostgresDeploymentRuntimeRepository(asPool(pool));

      await repository.updateRuntimeStatus(CTX, FIXTURE.deployment_id, "offline");

      const sql = pool.businessQueries()[0]?.sql ?? "";
      const setClause = sql.slice(sql.indexOf("SET "), sql.indexOf(" WHERE "));
      // `\bstatus\b` 不会命中 `runtime_status`（下划线是词字符），只命中裸的 `status` 列。
      expect(setClause).not.toMatch(/\bstatus\b/);
      expect(setClause).toContain("runtime_status = $3");
    });

    it("派生态取值不在闭集内 → 拒绝写入（不把脏值灌进缓存列）", async () => {
      const pool = new FakePool();
      const repository = new PostgresDeploymentRuntimeRepository(asPool(pool));

      const error = await repository
        .updateRuntimeStatus(CTX, FIXTURE.deployment_id, "broken" as unknown as RuntimeStatus)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(pool.businessQueries()).toHaveLength(0);
    });

    it("跨租户命中 0 行 → 静默不报错（C-64：0 行不等于越权）", async () => {
      const pool = new FakePool([{ contains: "UPDATE agent_deployments", rows: [], rowCount: 0 }]);
      const repository = new PostgresDeploymentRuntimeRepository(asPool(pool));

      await expect(
        repository.updateRuntimeStatus(CTX, FIXTURE.deployment_id, "online"),
      ).resolves.toBeUndefined();
    });
  });
});

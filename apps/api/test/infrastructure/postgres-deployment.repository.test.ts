/**
 * `PostgresDeploymentRepository` —— 期望态迁移的 SQL 纪律测试。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id` 条件；
 *   - ES-54：禁止 `SELECT *`；
 *   - 乐观锁：迁移必须带 `status = from_status` 条件（否则后写覆盖先写）；
 *   - 派生列 `runtime_status` 与期望态**同一次**写入（不允许两者分裂）。
 *
 * 用例编号：TC-DEP-STATE-REPO-1 ~ TC-DEP-STATE-REPO-3。
 */

import type { Pool } from "pg";

import { PostgresDeploymentRepository } from "../../src/infrastructure/lifecycle/postgres-deployment.repository";
import { FakePool, FIXTURE, requestContext, setConfigCalls } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

describe("PostgresDeploymentRepository —— 期望态迁移", () => {
  describe("TC-DEP-STATE-REPO-1 SQL 纪律", () => {
    it("UPDATE 带 tenant_id 条件（ES-56），且不带 SELECT *（ES-54）", async () => {
      const pool = new FakePool();
      const repository = new PostgresDeploymentRepository(asPool(pool));

      await repository.transitionDeploymentStatus(CTX, FIXTURE.deployment_id, {
        from_status: "draft",
        to_status: "enabled",
        runtime_status: "unknown",
      });

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("UPDATE agent_deployments");
      expect(sql).toContain("tenant_id = $1");
      expect(sql).not.toContain("SELECT *");
    });

    it("事务里设了租户上下文（FORCE ROW LEVEL SECURITY 下必需）", async () => {
      const pool = new FakePool();
      const repository = new PostgresDeploymentRepository(asPool(pool));

      await repository.transitionDeploymentStatus(CTX, FIXTURE.deployment_id, {
        from_status: "draft",
        to_status: "enabled",
        runtime_status: "unknown",
      });

      const configs = setConfigCalls(pool);
      expect(configs.map((config) => config.name)).toContain("app.tenant_id");
      expect(configs.find((config) => config.name === "app.tenant_id")?.value).toBe(
        FIXTURE.tenant_id,
      );
    });
  });

  describe("TC-DEP-STATE-REPO-2 乐观锁", () => {
    it("UPDATE 带 `status = from_status` 条件（后写不能覆盖先写的意图）", async () => {
      const pool = new FakePool();
      const repository = new PostgresDeploymentRepository(asPool(pool));

      await repository.transitionDeploymentStatus(CTX, FIXTURE.deployment_id, {
        from_status: "draft",
        to_status: "enabled",
        runtime_status: "unknown",
      });

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("status = $3");
      expect(query?.params).toEqual([
        FIXTURE.tenant_id,
        FIXTURE.deployment_id,
        "draft",
        "enabled",
        "unknown",
      ]);
    });

    it("命中一行 → true", async () => {
      const pool = new FakePool([{ contains: "UPDATE agent_deployments", rows: [], rowCount: 1 }]);
      const repository = new PostgresDeploymentRepository(asPool(pool));

      const applied = await repository.transitionDeploymentStatus(CTX, FIXTURE.deployment_id, {
        from_status: "draft",
        to_status: "enabled",
        runtime_status: "unknown",
      });

      expect(applied).toBe(true);
    });

    it("未命中（状态已被并发改动）→ false，不抛错", async () => {
      const pool = new FakePool([{ contains: "UPDATE agent_deployments", rows: [], rowCount: 0 }]);
      const repository = new PostgresDeploymentRepository(asPool(pool));

      const applied = await repository.transitionDeploymentStatus(CTX, FIXTURE.deployment_id, {
        from_status: "draft",
        to_status: "enabled",
        runtime_status: "unknown",
      });

      expect(applied).toBe(false);
    });
  });

  describe("TC-DEP-STATE-REPO-3 派生列与期望态同写", () => {
    it("runtime_status 与 status 在同一条 UPDATE 里写入", async () => {
      const pool = new FakePool();
      const repository = new PostgresDeploymentRepository(asPool(pool));

      await repository.transitionDeploymentStatus(CTX, FIXTURE.deployment_id, {
        from_status: "enabled",
        to_status: "disabled",
        runtime_status: "disabled",
      });

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("runtime_status = $5");
      expect(pool.businessQueries()).toHaveLength(1);
    });
  });
});

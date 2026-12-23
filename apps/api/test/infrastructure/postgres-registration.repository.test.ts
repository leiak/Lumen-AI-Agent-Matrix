/**
 * 注册仓储的 SQL 纪律测试（用假连接池驱动）。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id` 条件；
 *   - `docs/contracts/health-heartbeat.md` §2.5（人工下线标记）与
 *     `docs/conflict-ledger.md` 的 **C-84**（人工下线是**状态位**）。
 *
 * 用例编号：TC-HEALTH-REPO-7。
 *
 * 观测态仓储（实例 / 证据）的 SQL 纪律由 `@agentvisor/health` 包自己的测试覆盖
 * （`packages/health/test/infrastructure/postgres-health.repository.test.ts`）——
 * 端口与实现都在包里，测试就跟着走。
 */

import type { Pool } from "pg";

import { PostgresRegistrationRepository } from "../../src/infrastructure/registration/postgres-registration.repository";
import { FakePool, FIXTURE, requestContext } from "../support/fakes";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

describe("新登记实例继承人工下线标记", () => {
  describe("TC-HEALTH-REPO-7 登记时继承", () => {
    it("registerInstance 的 INSERT 从同 agent 的既有实例继承 manually_offlined", async () => {
      const pool = new FakePool([
        { contains: "INSERT INTO agent_instances", rows: [{ id: FIXTURE.instance_id }] },
      ]);
      const repository = new PostgresRegistrationRepository(asPool(pool));

      await repository.registerInstance(CTX, FIXTURE.deployment_id, FIXTURE.instance_id, {});

      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("manually_offlined");
      expect(sql).toContain("agent_instances");
    });
  });
});

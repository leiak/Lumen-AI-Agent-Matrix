/**
 * 租户目录仓储的 SQL 纪律测试（用假连接池驱动）。
 *
 * 覆盖的契约：
 *   - `docs/domain/tenancy-isolation.md`（RLS 强制规则；`tenants` 表不在 RLS 列表内，
 *     worker 才能枚举租户）；
 *   - `docs/data/database-ddl.sql`（`tenants` 表）；
 *   - ES-54（禁止 `SELECT *`）。
 *
 * 用例编号：TC-HEALTH-TENANT-1 ~ TC-HEALTH-TENANT-3。
 */

import type { Pool } from "pg";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import { PostgresTenantDirectoryRepository } from "../../src/infrastructure/postgres-tenant-directory.repository";
import { FakePool, requestContext } from "../support/fakes";

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/** worker 的上下文（internal 主体）。 */
const INTERNAL_CTX = requestContext({
  tenant_id: "",
  project_id: "",
  principal_type: "internal",
  roles: [],
  subject: "worker-health",
});

describe("PostgresTenantDirectoryRepository —— 跨租户枚举", () => {
  describe("TC-HEALTH-TENANT-1 读路径", () => {
    it("查 tenants 表并返回租户 id 列表", async () => {
      const pool = new FakePool([
        { contains: "FROM tenants", rows: [{ id: "tnt_A" }, { id: "tnt_B" }] },
      ]);
      const repository = new PostgresTenantDirectoryRepository(asPool(pool));

      const tenantIds = await repository.listTenantIds(INTERNAL_CTX);

      expect(tenantIds).toEqual(["tnt_A", "tnt_B"]);
      const sql = pool.businessQueries()[0]?.sql ?? "";
      expect(sql).toContain("FROM tenants");
      expect(sql).not.toContain("SELECT *");
    });

    it("跨租户事务：不设 app.tenant_id（tenants 表不在 RLS 列表内）", async () => {
      const pool = new FakePool([{ contains: "FROM tenants", rows: [{ id: "tnt_A" }] }]);
      const repository = new PostgresTenantDirectoryRepository(asPool(pool));

      await repository.listTenantIds(INTERNAL_CTX);

      const hasSetConfig = pool.recorded.some((query) => query.sql.includes("set_config"));
      expect(hasSetConfig).toBe(false);
    });
  });

  describe("TC-HEALTH-TENANT-3 空表", () => {
    it("空表 → 空数组（不是抛错）", async () => {
      const pool = new FakePool([{ contains: "FROM tenants", rows: [] }]);
      const repository = new PostgresTenantDirectoryRepository(asPool(pool));

      expect(await repository.listTenantIds(INTERNAL_CTX)).toEqual([]);
    });
  });

  describe("TC-HEALTH-TENANT-2 主体校验", () => {
    it("非 internal 主体 → 拒绝枚举租户（40004），且不发任何 SQL", async () => {
      const pool = new FakePool([{ contains: "FROM tenants", rows: [{ id: "tnt_A" }] }]);
      const repository = new PostgresTenantDirectoryRepository(asPool(pool));
      const userCtx = requestContext();

      const error = await repository.listTenantIds(userCtx).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(pool.businessQueries()).toHaveLength(0);
    });
  });
});

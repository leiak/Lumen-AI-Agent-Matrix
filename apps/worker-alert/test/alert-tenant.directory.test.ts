/**
 * 告警引擎的**租户目录**（跨租户只读枚举）的测试。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` R-44（`tenants` 不在 RLS 覆盖内，跨租户事务
 *     **只做只读枚举**）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 7 第 21 / 22 条；
 *   - 工程规范 ES-63（应用角色 `NOSUPERUSER` + `NOBYPASSRLS`）。
 *
 * ## 这里的越权面是**整个平台**
 *
 * 这一条 SQL 没有 `tenant_id` 条件——它是**唯一**一条没有的。所以它必须
 * 同时满足三条：只读、不设租户上下文（否则 RLS 会把它过滤成空集）、
 * 枚举结果只用来建立后续的租户上下文。
 *
 * 用例编号：TC-ALERT-DIR-1 ~ TC-ALERT-DIR-6。
 */

import { PostgresAlertTenantDirectory } from "../src/alert-tenant.directory";
import { createFakePool, findQuery } from "./helpers/fake-pool";

const ULID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

describe("跨租户只读枚举", () => {
  it("TC-ALERT-DIR-1：列出全部租户 id", async () => {
    const fake = createFakePool([
      {
        match: "FROM tenants",
        rows: [{ id: `tn_0${ULID}` }, { id: `tn_1${ULID}` }],
      },
    ]);
    const directory = new PostgresAlertTenantDirectory(fake.pool);
    const ids = await directory.listTenantIds();
    expect(ids).toEqual([`tn_0${ULID}`, `tn_1${ULID}`]);
  });

  it("TC-ALERT-DIR-2：SQL 是**只读**的 `SELECT`（不写任何行）", async () => {
    const fake = createFakePool([{ match: "FROM tenants", rows: [] }]);
    const directory = new PostgresAlertTenantDirectory(fake.pool);
    await directory.listTenantIds();
    const query = findQuery(fake.queries, "FROM tenants");
    expect(query?.sql.trim().startsWith("SELECT")).toBe(true);
    expect(query?.sql).not.toContain("INSERT");
    expect(query?.sql).not.toContain("UPDATE");
    expect(query?.sql).not.toContain("DELETE");
  });

  it("TC-ALERT-DIR-3：**不设**租户上下文（否则 RLS 会把枚举过滤成空集）", async () => {
    const fake = createFakePool([{ match: "FROM tenants", rows: [] }]);
    const directory = new PostgresAlertTenantDirectory(fake.pool);
    await directory.listTenantIds();
    expect(findQuery(fake.queries, "set_config('app.tenant_id'")).toBeUndefined();
  });

  it("TC-ALERT-DIR-4：结果按 id **升序**（枚举顺序稳定）", async () => {
    const fake = createFakePool([{ match: "FROM tenants", rows: [] }]);
    const directory = new PostgresAlertTenantDirectory(fake.pool);
    await directory.listTenantIds();
    const query = findQuery(fake.queries, "FROM tenants");
    expect(query?.sql).toContain("ORDER BY id ASC");
  });

  it("TC-ALERT-DIR-5：没有租户 → 空数组（不是 `undefined`）", async () => {
    const fake = createFakePool([{ match: "FROM tenants", rows: [] }]);
    const directory = new PostgresAlertTenantDirectory(fake.pool);
    expect(await directory.listTenantIds()).toEqual([]);
  });

  it("TC-ALERT-DIR-6：查询在**事务**里执行并正常提交", async () => {
    const fake = createFakePool([{ match: "FROM tenants", rows: [] }]);
    const directory = new PostgresAlertTenantDirectory(fake.pool);
    await directory.listTenantIds();
    expect(fake.queries[0]?.sql).toBe("BEGIN");
    expect(fake.queries[fake.queries.length - 1]?.sql).toBe("COMMIT");
  });
});

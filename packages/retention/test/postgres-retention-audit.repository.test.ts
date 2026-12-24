/**
 * 清理审计仓储的用例（`TC-RET-AUDIT-*`）。
 *
 * 契约依据：`docs/security/data-retention-and-masking.md` §4.1 / §4.3 / DM-15、
 * §3.4（`detail` 键白名单）、`docs/platform/audit-events.md` §6。
 */

import {
  RETENTION_AUDIT_ACTION,
  RETENTION_AUDIT_ACTOR_ID,
  RETENTION_AUDIT_ACTOR_TYPE,
  RETENTION_AUDIT_RESOURCE_TYPE,
} from "../src/domain/retention-audit";
import { PostgresRetentionAuditWriter } from "../src/infrastructure/postgres-retention-audit.repository";
import { internalRetentionContext } from "../src/application/run-retention-cleanup.usecase";
import { createFakePool } from "./support/fake-pool";

const TENANT = "tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const CTX = internalRetentionContext(TENANT);

describe("清理审计仓储", () => {
  it("TC-RET-AUDIT-1 写入的 action 是 system.retention.cleanup", async () => {
    const fake = createFakePool();
    const writer = new PostgresRetentionAuditWriter(fake.pool);
    await writer.write(CTX, { table: "call_records", deleted: 3 });
    const query = fake.businessQueries()[0];
    expect(query?.sql).toContain("INSERT INTO audit_events");
    expect(query?.params).toContain(RETENTION_AUDIT_ACTION);
    expect(RETENTION_AUDIT_ACTION).toBe("system.retention.cleanup");
  });

  it("TC-RET-AUDIT-2 执行身份是 system / retention-job / system", async () => {
    const fake = createFakePool();
    const writer = new PostgresRetentionAuditWriter(fake.pool);
    await writer.write(CTX, { table: "call_records", deleted: 3 });
    const params = fake.businessQueries()[0]?.params ?? [];
    expect(params).toContain(RETENTION_AUDIT_ACTOR_ID);
    expect(params).toContain(RETENTION_AUDIT_ACTOR_TYPE);
    expect(params).toContain(RETENTION_AUDIT_RESOURCE_TYPE);
    expect(RETENTION_AUDIT_ACTOR_ID).toBe("retention-job");
    expect(RETENTION_AUDIT_ACTOR_TYPE).toBe("system");
    expect(RETENTION_AUDIT_RESOURCE_TYPE).toBe("system");
  });

  it("TC-RET-AUDIT-3 detail 只含 table 与 deleted 两个键（白名单）", async () => {
    const fake = createFakePool();
    const writer = new PostgresRetentionAuditWriter(fake.pool);
    await writer.write(CTX, { table: "tasks", deleted: 0 });
    const params = fake.businessQueries()[0]?.params ?? [];
    const detail = params.find(
      (item): item is string => typeof item === "string" && item.startsWith("{"),
    );
    expect(detail).toBeDefined();
    expect(Object.keys(JSON.parse(detail as string)).sort()).toEqual(["deleted", "table"]);
  });

  it("TC-RET-AUDIT-4 零行也写成一条审计（deleted = 0）", async () => {
    const fake = createFakePool();
    const writer = new PostgresRetentionAuditWriter(fake.pool);
    await writer.write(CTX, { table: "audit_events", deleted: 0 });
    const params = fake.businessQueries()[0]?.params ?? [];
    expect(params).toContain("audit_events");
    expect(params).toContain(JSON.stringify({ table: "audit_events", deleted: 0 }));
  });

  it("TC-RET-AUDIT-5 写在带租户上下文的事务里（audit_events 在 RLS 列表内）", async () => {
    const fake = createFakePool();
    const writer = new PostgresRetentionAuditWriter(fake.pool);
    await writer.write(CTX, { table: "call_records", deleted: 1 });
    expect(fake.queries[0]?.sql).toBe("BEGIN");
    expect(fake.queries.some((item) => item.sql.includes("set_config('app.tenant_id'"))).toBe(true);
    expect(fake.queries[fake.queries.length - 1]?.sql).toBe("COMMIT");
  });

  it("TC-RET-AUDIT-6 审计 id 使用 aud_ 前缀", async () => {
    const fake = createFakePool();
    const writer = new PostgresRetentionAuditWriter(fake.pool);
    await writer.write(CTX, { table: "call_records", deleted: 1 });
    const id = fake.businessQueries()[0]?.params?.[0];
    expect(typeof id).toBe("string");
    expect((id as string).startsWith("aud_")).toBe(true);
  });
});

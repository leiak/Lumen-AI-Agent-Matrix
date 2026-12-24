/**
 * 保留期设置仓储的用例（`TC-RET-SET-*`）。
 *
 * 契约依据：`docs/security/data-retention-and-masking.md` §1 / DM-01。
 */

import { PlatformError } from "@agentvisor/protocol";

import { PostgresRetentionSettingsRepository } from "../src/infrastructure/postgres-retention-settings.repository";
import { RetentionPolicyError } from "../src/domain/retention-policy";
import { internalRetentionContext } from "../src/application/run-retention-cleanup.usecase";
import { createFakePool } from "./support/fake-pool";

const CTX = internalRetentionContext("");
const VALID = {
  call_records_days: 30,
  audit_events_days: 365,
  tasks_days: 7,
  events_days: 30,
  logs_days: 14,
  traces_days: 14,
};

describe("保留期设置仓储", () => {
  it("TC-RET-SET-1 从 platform_settings 读 retention.default", async () => {
    const fake = createFakePool([{ match: "FROM platform_settings", rows: [{ value: VALID }] }]);
    const repository = new PostgresRetentionSettingsRepository(fake.pool);
    await expect(repository.loadPolicy(CTX)).resolves.toEqual(VALID);
    expect(fake.businessQueries()[0]?.sql).toContain("FROM platform_settings");
    expect(fake.businessQueries()[0]?.params).toEqual(["retention.default"]);
  });

  it("TC-RET-SET-2 读平台级配置时不设租户上下文（表不在 RLS 列表内）", async () => {
    const fake = createFakePool([{ match: "FROM platform_settings", rows: [{ value: VALID }] }]);
    const repository = new PostgresRetentionSettingsRepository(fake.pool);
    await repository.loadPolicy(CTX);
    expect(fake.queries.some((item) => item.sql.includes("set_config('app.tenant_id'"))).toBe(
      false,
    );
  });

  it("TC-RET-SET-3 配置缺失时报错而不是退回默认值", async () => {
    const fake = createFakePool([{ match: "FROM platform_settings", rows: [] }]);
    const repository = new PostgresRetentionSettingsRepository(fake.pool);
    await expect(repository.loadPolicy(CTX)).rejects.toBeInstanceOf(PlatformError);
  });

  it("TC-RET-SET-4 配置不合法时报错（缺项 / 非整数）", async () => {
    const fake = createFakePool([
      { match: "FROM platform_settings", rows: [{ value: { ...VALID, tasks_days: 0 } }] },
    ]);
    const repository = new PostgresRetentionSettingsRepository(fake.pool);
    await expect(repository.loadPolicy(CTX)).rejects.toBeInstanceOf(RetentionPolicyError);
  });

  it("TC-RET-SET-5 非 internal 主体被拒绝（SQL 之前就拒绝）", async () => {
    const fake = createFakePool([{ match: "FROM platform_settings", rows: [{ value: VALID }] }]);
    const repository = new PostgresRetentionSettingsRepository(fake.pool);
    await expect(repository.loadPolicy({ ...CTX, principal_type: "user" })).rejects.toBeInstanceOf(
      PlatformError,
    );
    expect(fake.queries).toHaveLength(0);
  });
});

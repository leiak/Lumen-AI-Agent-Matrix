/**
 * 保留期清理编排用例的用例（`TC-RET-APP-*`）。
 *
 * 契约依据：`docs/security/data-retention-and-masking.md` §4.1 / §4.3 / DM-15、
 * `docs/adr/0010-event-outbox-and-data-lifecycle.md` §4（幂等 + 按租户分批）。
 */

import {
  DEFAULT_CLEANUP_BATCH_SIZE,
  RunRetentionCleanupUseCase,
  internalRetentionContext,
} from "../src/application/run-retention-cleanup.usecase";
import {
  FakeRetentionAuditWriter,
  FakeRetentionCleanupRepository,
  FakeRetentionSettingsRepository,
  FakeTenantDirectory,
} from "./support/fakes";

const NOW = new Date("2026-12-24T00:00:00.000Z");
const TENANT_A = "tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const TENANT_B = "tn_2K8QF3M5T7X9B1C3D5F7H9J2M4";

function build(overrides: {
  settings?: FakeRetentionSettingsRepository;
  tenants?: FakeTenantDirectory;
  cleanup?: FakeRetentionCleanupRepository;
  audit?: FakeRetentionAuditWriter;
  batchSize?: number;
}): RunRetentionCleanupUseCase {
  return new RunRetentionCleanupUseCase(
    overrides.settings ?? new FakeRetentionSettingsRepository(),
    overrides.tenants ?? new FakeTenantDirectory(),
    overrides.cleanup ?? new FakeRetentionCleanupRepository(),
    overrides.audit ?? new FakeRetentionAuditWriter(),
    overrides.batchSize === undefined ? {} : { batchSize: overrides.batchSize },
  );
}

describe("保留期清理编排", () => {
  it("TC-RET-APP-1 保留期从配置表读，且每轮只读一次", async () => {
    const settings = new FakeRetentionSettingsRepository();
    await build({ settings }).run(NOW);
    expect(settings.reads).toBe(1);
  });

  it("TC-RET-APP-2 每个租户的每张表都被清理一次", async () => {
    const cleanup = new FakeRetentionCleanupRepository();
    await build({ cleanup }).run(NOW);
    // 1 个租户 × 8 张表 = 8 次删除调用。
    expect(cleanup.calls).toHaveLength(8);
    expect(new Set(cleanup.calls.map((call) => call.table)).size).toBe(8);
    expect(cleanup.calls.every((call) => call.tenant_id === TENANT_A)).toBe(true);
  });

  it("TC-RET-APP-3 截止时刻由保留期键算出并传给仓储", async () => {
    const cleanup = new FakeRetentionCleanupRepository();
    await build({ cleanup }).run(NOW);
    const call = cleanup.calls.find((item) => item.table === "call_records");
    expect(call?.cutoff?.toISOString()).toBe("2026-11-24T00:00:00.000Z");
  });

  it("TC-RET-APP-4 存在性谓词的目标不传截止时刻", async () => {
    const cleanup = new FakeRetentionCleanupRepository();
    await build({ cleanup }).run(NOW);
    const call = cleanup.calls.find((item) => item.table === "agent_config_items");
    expect(call?.cutoff).toBeUndefined();
  });

  it("TC-RET-APP-5 不足一批即停止（不空转）", async () => {
    const cleanup = new FakeRetentionCleanupRepository({
      call_records: [3],
    });
    await build({ cleanup, batchSize: 10 }).run(NOW);
    expect(cleanup.calls.filter((call) => call.table === "call_records")).toHaveLength(1);
  });

  it("TC-RET-APP-6 满一批时继续下一批", async () => {
    const cleanup = new FakeRetentionCleanupRepository({
      call_records: [10, 10, 4],
    });
    await build({ cleanup, batchSize: 10 }).run(NOW);
    expect(cleanup.calls.filter((call) => call.table === "call_records")).toHaveLength(3);
  });

  it("TC-RET-APP-7 删除行数按批累加", async () => {
    const cleanup = new FakeRetentionCleanupRepository({ call_records: [10, 10, 4] });
    const summary = await build({ cleanup, batchSize: 10 }).run(NOW);
    expect(summary.deleted).toBe(24);
  });

  it("TC-RET-APP-8 零行也写审计（DM-15）", async () => {
    const audit = new FakeRetentionAuditWriter();
    await build({ audit }).run(NOW);
    expect(audit.entries).toHaveLength(8);
    expect(audit.entries.every((entry) => entry.deleted === 0)).toBe(true);
    expect(audit.entries.map((entry) => entry.table)).toContain("call_records");
  });

  it("TC-RET-APP-9 审计按 (租户, 表) 各一条", async () => {
    const audit = new FakeRetentionAuditWriter();
    const tenants = new FakeTenantDirectory([TENANT_A, TENANT_B]);
    await build({ audit, tenants }).run(NOW);
    expect(audit.entries).toHaveLength(16);
    expect(audit.tenants.filter((id) => id === TENANT_A)).toHaveLength(8);
    expect(audit.tenants.filter((id) => id === TENANT_B)).toHaveLength(8);
  });

  it("TC-RET-APP-10 审计记录表名与删除行数", async () => {
    const audit = new FakeRetentionAuditWriter();
    const cleanup = new FakeRetentionCleanupRepository({ tasks: [2] });
    await build({ audit, cleanup }).run(NOW);
    const entry = audit.entries.find((item) => item.table === "tasks");
    expect(entry).toEqual({ table: "tasks", deleted: 2 });
  });

  it("TC-RET-APP-11 一个租户的一张表失败不影响其它表", async () => {
    const cleanup = new FakeRetentionCleanupRepository(
      {},
      { [`${TENANT_A}:tasks`]: new Error("连接池打满") },
    );
    const audit = new FakeRetentionAuditWriter();
    const summary = await build({ cleanup, audit }).run(NOW);
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0]).toMatchObject({ tenant_id: TENANT_A, table: "tasks" });
    // 其余七张表照常清理并写审计。
    expect(audit.entries).toHaveLength(7);
    expect(audit.entries.map((entry) => entry.table)).not.toContain("tasks");
  });

  it("TC-RET-APP-12 保留期策略读不出来时整轮失败，不删任何数据", async () => {
    const cleanup = new FakeRetentionCleanupRepository();
    const settings = new FakeRetentionSettingsRepository(new Error("配置缺失"));
    await expect(build({ settings, cleanup }).run(NOW)).rejects.toThrow("配置缺失");
    expect(cleanup.calls).toHaveLength(0);
  });

  it("TC-RET-APP-13 租户名录读不出来时整轮失败", async () => {
    const tenants = new FakeTenantDirectory();
    jest.spyOn(tenants, "listTenantIds").mockRejectedValue(new Error("数据库不可用"));
    const cleanup = new FakeRetentionCleanupRepository();
    await expect(build({ tenants, cleanup }).run(NOW)).rejects.toThrow("数据库不可用");
    expect(cleanup.calls).toHaveLength(0);
  });

  it("TC-RET-APP-14 汇总按表给出删除行数", async () => {
    const cleanup = new FakeRetentionCleanupRepository({ call_records: [5], tasks: [1] });
    const summary = await build({ cleanup }).run(NOW);
    expect(summary.tenants).toBe(1);
    expect(summary.tables.find((item) => item.table === "call_records")?.deleted).toBe(5);
    expect(summary.tables.find((item) => item.table === "tasks")?.deleted).toBe(1);
    expect(summary.tables.find((item) => item.table === "audit_events")?.deleted).toBe(0);
  });

  it("TC-RET-APP-15 内部上下文的租户随目标切换", () => {
    expect(internalRetentionContext(TENANT_A).tenant_id).toBe(TENANT_A);
    expect(internalRetentionContext(TENANT_A).principal_type).toBe("internal");
    expect(internalRetentionContext(TENANT_A).subject).toBe("worker-cleanup");
  });

  it("TC-RET-APP-16 批量大小非法时用例直接拒绝构造", () => {
    expect(() => build({ batchSize: 0 })).toThrow(/批量大小/);
  });

  it("TC-RET-APP-17 默认批量大小是 10000", () => {
    expect(DEFAULT_CLEANUP_BATCH_SIZE).toBe(10_000);
  });

  it("TC-RET-APP-18 保留期策略缺项时整轮失败（不退回默认值）", async () => {
    const settings = new FakeRetentionSettingsRepository(
      new Error("retention.default.tasks_days 必须是 ≥ 1 的整数天"),
    );
    const cleanup = new FakeRetentionCleanupRepository();
    await expect(build({ settings, cleanup }).run(NOW)).rejects.toThrow(/tasks_days/);
    expect(cleanup.calls).toHaveLength(0);
  });

  it("TC-RET-APP-19 第二个租户的截止时刻与第一个一致", async () => {
    const cleanup = new FakeRetentionCleanupRepository();
    const tenants = new FakeTenantDirectory([TENANT_A, TENANT_B]);
    await build({ cleanup, tenants }).run(NOW);
    const cutoffs = cleanup.calls
      .filter((call) => call.table === "call_records")
      .map((call) => call.cutoff?.toISOString());
    expect(cutoffs).toEqual(["2026-11-24T00:00:00.000Z", "2026-11-24T00:00:00.000Z"]);
  });

  it("TC-RET-APP-20 策略只在每轮开始时读一次（周期刷新落在轮次边界）", async () => {
    const settings = new FakeRetentionSettingsRepository();
    const useCase = build({ settings });
    await useCase.run(NOW);
    await useCase.run(NOW);
    expect(settings.reads).toBe(2);
  });
});

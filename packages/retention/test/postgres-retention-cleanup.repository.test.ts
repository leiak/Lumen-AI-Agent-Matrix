/**
 * 清理仓储的用例（`TC-RET-REPO-*`）。
 *
 * 契约依据：`docs/security/data-retention-and-masking.md` §4.2、
 * DM-13（显式 `tenant_id` / 按租户分批 / 非超级用户）、DM-14（显式时间谓词）、
 * ES-54（禁 `SELECT *`）。
 */

import { PostgresRetentionCleanupRepository } from "../src/infrastructure/postgres-retention-cleanup.repository";
import { CLEANUP_TARGETS, findCleanupTarget } from "../src/domain/cleanup-target";
import { createFakePool, type RecordedQuery } from "./support/fake-pool";
import { internalRetentionContext } from "../src/application/run-retention-cleanup.usecase";

const TENANT = "tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const CTX = internalRetentionContext(TENANT);
const CUTOFF = new Date("2026-11-24T00:00:00.000Z");

async function deleteFor(targetId: string): Promise<{
  deleted: number;
  query: RecordedQuery | undefined;
  fake: ReturnType<typeof createFakePool>;
}> {
  const fake = createFakePool([{ match: `DELETE FROM ${targetId}`, rowCount: 7 }]);
  const repository = new PostgresRetentionCleanupRepository(fake.pool);
  const target = findCleanupTarget(targetId as never);
  const cutoff = target.expiry === "orphan" ? undefined : CUTOFF;
  const deleted = await repository.deleteBatch(CTX, target, cutoff, 100);
  const query = fake.businessQueries()[0];
  return { deleted, query, fake };
}

describe("清理仓储", () => {
  it("TC-RET-REPO-1 删除语句显式带 tenant_id 条件", async () => {
    const { query } = await deleteFor("call_records");
    expect(query?.sql).toContain("tenant_id = $1");
    expect(query?.params[0]).toBe(TENANT);
  });

  it("TC-RET-REPO-2 删除语句带显式时间谓词（DM-14）", async () => {
    const { query } = await deleteFor("call_records");
    expect(query?.sql).toContain("started_at < $2");
    expect(query?.params[1]).toBe(CUTOFF);
  });

  it("TC-RET-REPO-3 删除语句不使用 SELECT *", async () => {
    for (const target of CLEANUP_TARGETS) {
      const { query } = await deleteFor(target.id);
      expect(query?.sql).not.toMatch(/SELECT\s+\*/i);
    }
  });

  it("TC-RET-REPO-4 分批用子查询 LIMIT，不使用 PostgreSQL 不支持的 DELETE ... LIMIT", async () => {
    const { query } = await deleteFor("call_records");
    // PostgreSQL 不支持 `DELETE ... LIMIT`：批量必须写在子查询里，
    // 因此 `WHERE id IN (` 与 `LIMIT $3` 必须同时出现，且 LIMIT 落在子查询末尾。
    expect(query?.sql).toContain("WHERE id IN (");
    expect(query?.sql).toMatch(/LIMIT \$3\s*\n\s*\)/);
    expect(query?.params[2]).toBe(100);
  });

  it("TC-RET-REPO-5 删除在带租户上下文的事务里执行", async () => {
    const { fake } = await deleteFor("call_records");
    const sqls = fake.queries.map((item) => item.sql);
    expect(sqls[0]).toBe("BEGIN");
    expect(sqls.some((sql) => sql.includes("set_config('app.tenant_id'"))).toBe(true);
    expect(sqls[sqls.length - 1]).toBe("COMMIT");
  });

  it("TC-RET-REPO-6 返回本批实际删除的行数", async () => {
    const { deleted } = await deleteFor("tasks");
    expect(deleted).toBe(7);
  });

  it("TC-RET-REPO-7 任务只清理终态行", async () => {
    const { query } = await deleteFor("tasks");
    expect(query?.sql).toContain("status IN ('succeeded','failed','canceled','timeout')");
  });

  it("TC-RET-REPO-8 事件发件箱只清理已发布与已死信的行", async () => {
    const { query } = await deleteFor("event_outbox");
    expect(query?.sql).toContain("status IN ('published','dead_lettered')");
  });

  it("TC-RET-REPO-9 健康证据只清理已下线实例的行", async () => {
    const { query } = await deleteFor("agent_health_evidence");
    expect(query?.sql).toContain("manually_offlined");
    expect(query?.sql).toContain("health_status = 'unreachable'");
  });

  it("TC-RET-REPO-10 配置项只清理作用域主体已不存在的孤儿行", async () => {
    const { query } = await deleteFor("agent_config_items");
    expect(query?.sql).toContain("scope_type = 'deployment'");
    expect(query?.sql).toContain("NOT EXISTS");
    // 部署是软删除的：软删除的部署也算"主体已不存在"。
    expect(query?.sql).toContain("d.status <> 'deleted'");
    expect(query?.sql).toContain("d.deleted_at IS NULL");
    // 存在性谓词的目标不带时间参数。
    expect(query?.params).toHaveLength(2);
    expect(query?.params[1]).toBe(100);
  });

  it("TC-RET-REPO-11 已吊销凭证按 revoked_at 判定", async () => {
    const { query } = await deleteFor("agent_credentials_inbound");
    expect(query?.sql).toContain("status = 'revoked'");
    expect(query?.sql).toContain("revoked_at < $2");
  });

  it("TC-RET-REPO-12 缺少截止线的时间型目标被拒绝", async () => {
    const fake = createFakePool();
    const repository = new PostgresRetentionCleanupRepository(fake.pool);
    await expect(
      repository.deleteBatch(CTX, findCleanupTarget("call_records"), undefined, 100),
    ).rejects.toThrow(/时间截止线/);
  });

  it("TC-RET-REPO-13 批量大小非法时被拒绝", async () => {
    const fake = createFakePool();
    const repository = new PostgresRetentionCleanupRepository(fake.pool);
    await expect(
      repository.deleteBatch(CTX, findCleanupTarget("call_records"), CUTOFF, 0),
    ).rejects.toThrow(/批量大小/);
  });

  it("TC-RET-REPO-14 每张表都有一条对应的删除语句", async () => {
    for (const target of CLEANUP_TARGETS) {
      const { query } = await deleteFor(target.id);
      expect(query?.sql).toContain(`DELETE FROM ${target.id}`);
    }
  });
});

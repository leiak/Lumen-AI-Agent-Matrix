/**
 * 编排仓储（PostgreSQL 实现）的单元测试。
 *
 * 覆盖对象：`apps/api/src/infrastructure/orchestration/postgres-orchestration.repository.ts`
 *
 * ## 为什么用假连接池而不是真库
 *
 * SQL 的**正确性**由 `docs/data/ddl-smoke-test.sql`（M0-8 门禁）在真 PostgreSQL 16
 * 上验证；这里负责的是**分支逻辑**——
 *
 *   - 唯一键冲突（SQLSTATE `23505`）为什么翻译成 `10005 CONFLICT` 而不是 `50004`；
 *   - 读不到行时为什么返回 `null`、写后读不到行时为什么抛 `50001`；
 *   - 每条 SQL 有没有带 `tenant_id` / `project_id` 条件。
 *
 * ## 假连接池顺带做 SQL 形状校验
 *
 * `FakePool` 每条 SQL 都核对"占位符序号 === 参数下标"，不一致**立刻**抛错——
 * 这类错误只有真库在执行期才暴露（见 `test/support/fakes.ts` 的注释）。
 *
 * ## 用例编号
 *
 * `TC-ORC-REPO-1` ~ `TC-ORC-REPO-22`（本文件）。
 *
 * 编号写在**每条 `it` 的标题开头**，一条用例一个号，方便逐条追溯。
 * 同一个编号**只出现在一个文件里**——跨文件不重复，是门禁的硬要求。
 */

import type { Pool } from "pg";
import { ERROR_CODES } from "@agentvisor/protocol";

import { PostgresOrchestrationRepository } from "../../src/infrastructure/orchestration/postgres-orchestration.repository";
import { FakePool, FIXTURE, requestContext, setConfigCalls } from "../support/fakes";
import type { OrchestrationInsert } from "../../src/application/orchestration/orchestration.repository";
import type { SqlScriptEntry } from "../support/fakes";

/** 编排 id（`orc_` + 26 位 ULID）。 */
const ORC_ID = "orc_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 执行 id（`exec_` + 26 位 ULID）。 */
const EXECUTION_ID = "exec_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/**
 * 一行 `orchestrations` 的数据库形状。
 *
 * 缺省值刻意取"全 null / 全空"——这样一次断言就能同时覆盖
 * `?? undefined` 的**左分支**；再用 `overrides` 覆盖成"有值"来覆盖右分支。
 */
function orchestrationRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ORC_ID,
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    environment_id: FIXTURE.environment_id,
    name: "demo",
    version: "1.0.0",
    dsl: { schema_version: "1.0", name: "demo", nodes: [], edges: [] },
    status: "draft",
    temporal_workflow_id: null,
    temporal_run_id: null,
    last_execution_id: null,
    last_execution_status: null,
    created_by: FIXTURE.subject,
    created_at: "2026-12-24T08:00:00.000Z",
    updated_at: "2026-12-24T08:00:00.000Z",
    ...overrides,
  };
}

/** 造一个仓储 + 它的假连接池。 */
function createRepository(script: readonly SqlScriptEntry[]): {
  readonly repository: PostgresOrchestrationRepository;
  readonly pool: FakePool;
} {
  const pool = new FakePool(script);
  return {
    repository: new PostgresOrchestrationRepository(pool as unknown as Pool),
    pool,
  };
}

/** 造一个"唯一键冲突"的数据库错误（PostgreSQL 的 SQLSTATE 是 `23505`）。 */
function uniqueViolation(): Error {
  return Object.assign(new Error("duplicate key value violates unique constraint"), {
    code: "23505",
  });
}

describe("编排仓储（PostgreSQL）", () => {
  const ctx = requestContext();

  describe("列表", () => {
    it("TC-ORC-REPO-1 返回条目与总数（count 列是字符串，按 Number 归一）", async () => {
      const { repository } = createRepository([
        { contains: "ORDER BY created_at DESC", rows: [orchestrationRow()] },
        { contains: "count(*)", rows: [{ total: "7" }] },
      ]);

      const page = await repository.list(ctx, 1, 20);

      expect(page.total).toBe(7);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]?.id).toBe(ORC_ID);
    });

    it("TC-ORC-REPO-2 count 查询没有行 → 总数兜底为 0（不是 NaN）", async () => {
      const { repository } = createRepository([
        { contains: "ORDER BY created_at DESC", rows: [] },
        { contains: "count(*)", rows: [] },
      ]);

      const page = await repository.list(ctx, 1, 20);

      expect(page.total).toBe(0);
      expect(page.items).toEqual([]);
    });

    it("TC-ORC-REPO-3 每条 SQL 都带 tenant_id / project_id 条件，且在事务里设置租户上下文", async () => {
      const { repository, pool } = createRepository([
        { contains: "ORDER BY created_at DESC", rows: [] },
        { contains: "count(*)", rows: [{ total: "0" }] },
      ]);

      await repository.list(ctx, 1, 20);

      const queries = pool.businessQueries();
      expect(queries).toHaveLength(2);
      for (const query of queries) {
        expect(query.sql).toContain("tenant_id = $1");
        expect(query.sql).toContain("project_id = $2");
      }
      expect(setConfigCalls(pool)).toEqual([{ name: "app.tenant_id", value: FIXTURE.tenant_id }]);
    });

    it("TC-ORC-REPO-4 分页参数被推进参数数组（LIMIT / OFFSET 靠占位符，不是字符串拼接）", async () => {
      const { repository, pool } = createRepository([
        { contains: "ORDER BY created_at DESC", rows: [] },
        { contains: "count(*)", rows: [{ total: "0" }] },
      ]);

      await repository.list(ctx, 3, 10);

      const listQuery = pool.businessQueries()[0];
      expect(listQuery?.params).toEqual([FIXTURE.tenant_id, FIXTURE.project_id, 10, 20]);
      expect(listQuery?.sql).toContain("LIMIT $3 OFFSET $4");
    });
  });

  describe("详情", () => {
    it("TC-ORC-REPO-5 查到 → 空列映射成 undefined（不是 null）", async () => {
      const { repository } = createRepository([
        { contains: "AND id = $3", rows: [orchestrationRow()] },
      ]);

      const entry = await repository.find(ctx, ORC_ID);

      expect(entry).not.toBeNull();
      expect(entry?.temporal_workflow_id).toBeUndefined();
      expect(entry?.temporal_run_id).toBeUndefined();
      expect(entry?.last_execution_id).toBeUndefined();
      expect(entry?.last_execution_status).toBeUndefined();
    });

    it("TC-ORC-REPO-6 查到 → 有值的列原样透传（Temporal 关联 / 上次执行态）", async () => {
      const { repository } = createRepository([
        {
          contains: "AND id = $3",
          rows: [
            orchestrationRow({
              status: "active",
              temporal_workflow_id: "demo__1.0.0__exec_1",
              temporal_run_id: "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
              last_execution_id: EXECUTION_ID,
              last_execution_status: "completed",
            }),
          ],
        },
      ]);

      const entry = await repository.find(ctx, ORC_ID);

      expect(entry?.status).toBe("active");
      expect(entry?.temporal_workflow_id).toBe("demo__1.0.0__exec_1");
      expect(entry?.temporal_run_id).toBe("run_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
      expect(entry?.last_execution_id).toBe(EXECUTION_ID);
      expect(entry?.last_execution_status).toBe("completed");
    });

    it("TC-ORC-REPO-7 查不到 → 返回 null（不是抛错）", async () => {
      const { repository } = createRepository([]);

      expect(await repository.find(ctx, ORC_ID)).toBeNull();
    });

    it("TC-ORC-REPO-8 时间戳是 Date 时归一成 ISO 字符串", async () => {
      const { repository } = createRepository([
        {
          contains: "AND id = $3",
          rows: [orchestrationRow({ created_at: new Date("2026-12-24T08:00:00.000Z") })],
        },
      ]);

      const entry = await repository.find(ctx, ORC_ID);

      expect(entry?.created_at).toBe("2026-12-24T08:00:00.000Z");
    });
  });

  describe("创建", () => {
    const insertInput: OrchestrationInsert = {
      environment_id: FIXTURE.environment_id,
      name: "demo",
      version: "1.0.0",
      dsl: { schema_version: "1.0" } as unknown as OrchestrationInsert["dsl"],
      created_by: FIXTURE.subject,
    };

    it("TC-ORC-REPO-9 插入成功 → 返回映射后的记录", async () => {
      const { repository } = createRepository([
        { contains: "INSERT INTO orchestrations", rows: [orchestrationRow()] },
      ]);

      const entry = await repository.insert(ctx, insertInput);

      expect(entry.id).toBe(ORC_ID);
      expect(entry.name).toBe("demo");
    });

    it("TC-ORC-REPO-10 新生成的 id 满足 DDL 的 CHECK 约束形状（`orc_` + 26 位 ULID）", async () => {
      const { repository, pool } = createRepository([
        { contains: "INSERT INTO orchestrations", rows: [orchestrationRow()] },
      ]);

      await repository.insert(ctx, insertInput);

      const insertQuery = pool.businessQueries()[0];
      expect(String(insertQuery?.params[0])).toMatch(/^orc_[0-9A-HJKMNP-TV-Z]{26}$/);
    });

    it("TC-ORC-REPO-11 唯一键冲突（23505）→ 10005 CONFLICT，并带上冲突的键", async () => {
      const { repository } = createRepository([
        { contains: "INSERT INTO orchestrations", rows: [], error: uniqueViolation() },
      ]);

      const error = await repository.insert(ctx, insertInput).catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: {
          name: "demo",
          version: "1.0.0",
          environment_id: FIXTURE.environment_id,
        },
      });
    });

    it("TC-ORC-REPO-12 插入后读不到行 → 50001 INTERNAL_ERROR（不是静默返回空）", async () => {
      const { repository } = createRepository([
        { contains: "INSERT INTO orchestrations", rows: [] },
      ]);

      const error = await repository.insert(ctx, insertInput).catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.INTERNAL_ERROR });
    });

    it("TC-ORC-REPO-13 非唯一键的数据库错误原样抛出（不被翻译成 10005）", async () => {
      const boom = new Error("连接中断");
      const { repository } = createRepository([
        { contains: "INSERT INTO orchestrations", rows: [], error: boom },
      ]);

      const error = await repository.insert(ctx, insertInput).catch((caught: unknown) => caught);

      expect(error).toBe(boom);
    });

    it("TC-ORC-REPO-14 抛出的不是对象时也原样透传（不误判成唯一键冲突）", async () => {
      const { repository } = createRepository([
        { contains: "INSERT INTO orchestrations", rows: [], error: "boom" as unknown as Error },
      ]);

      const error = await repository.insert(ctx, insertInput).catch((caught: unknown) => caught);

      expect(error).toBe("boom");
    });

    it("TC-ORC-REPO-15 抛出 null 时也原样透传（null 不是唯一键冲突）", async () => {
      const { repository } = createRepository([
        { contains: "INSERT INTO orchestrations", rows: [], error: null as unknown as Error },
      ]);

      const error = await repository.insert(ctx, insertInput).catch((caught: unknown) => caught);

      expect(error).toBeNull();
    });
  });

  describe("更新", () => {
    it("TC-ORC-REPO-16 更新成功 → 只改 name / version，DSL 原样不动", async () => {
      const { repository, pool } = createRepository([
        {
          contains: "SET name = $4",
          rows: [orchestrationRow({ name: "demo2", version: "1.0.1" })],
        },
      ]);

      const entry = await repository.update(ctx, ORC_ID, { name: "demo2", version: "1.0.1" });

      expect(entry?.name).toBe("demo2");
      expect(entry?.version).toBe("1.0.1");
      const updateQuery = pool.businessQueries()[0];
      expect(updateQuery?.sql).not.toContain("dsl =");
      expect(updateQuery?.params).toEqual([
        FIXTURE.tenant_id,
        FIXTURE.project_id,
        ORC_ID,
        "demo2",
        "1.0.1",
      ]);
    });

    it("TC-ORC-REPO-17 编排不存在 → 返回 null", async () => {
      const { repository } = createRepository([{ contains: "SET name = $4", rows: [] }]);

      expect(await repository.update(ctx, ORC_ID, { name: "x", version: "1" })).toBeNull();
    });

    it("TC-ORC-REPO-18 唯一键冲突（23505）→ 10005 CONFLICT", async () => {
      const { repository } = createRepository([
        { contains: "SET name = $4", rows: [], error: uniqueViolation() },
      ]);

      const error = await repository
        .update(ctx, ORC_ID, { name: "demo2", version: "1.0.1" })
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: { name: "demo2", version: "1.0.1" },
      });
    });

    it("TC-ORC-REPO-19 非唯一键的数据库错误原样抛出", async () => {
      const boom = new Error("死锁");
      const { repository } = createRepository([
        { contains: "SET name = $4", rows: [], error: boom },
      ]);

      const error = await repository
        .update(ctx, ORC_ID, { name: "demo2", version: "1.0.1" })
        .catch((caught: unknown) => caught);

      expect(error).toBe(boom);
    });
  });

  describe("环境", () => {
    it("TC-ORC-REPO-20 查到 → 返回环境名与归属项目", async () => {
      const { repository } = createRepository([
        {
          contains: "FROM environments",
          rows: [{ name: "dev", project_id: FIXTURE.project_id }],
        },
      ]);

      const environment = await repository.findEnvironment(ctx, FIXTURE.environment_id);

      expect(environment).toEqual({ name: "dev", project_id: FIXTURE.project_id });
    });

    it("TC-ORC-REPO-21 查不到 → 返回 null（调用方据此判定「环境不在本租户视野里」）", async () => {
      const { repository } = createRepository([{ contains: "FROM environments", rows: [] }]);

      expect(await repository.findEnvironment(ctx, FIXTURE.environment_id)).toBeNull();
    });

    it("TC-ORC-REPO-22 环境查询按 tenant_id + id 定位（不按项目）", async () => {
      const { repository, pool } = createRepository([
        {
          contains: "FROM environments",
          rows: [{ name: "dev", project_id: FIXTURE.project_id }],
        },
      ]);

      await repository.findEnvironment(ctx, FIXTURE.environment_id);

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("tenant_id = $1");
      expect(query?.sql).toContain("AND id = $2");
      expect(query?.params).toEqual([FIXTURE.tenant_id, FIXTURE.environment_id]);
    });
  });
});

/**
 * 编排**执行态镜像**仓储（PostgreSQL 实现）的单元测试。
 *
 * 覆盖对象：`apps/api/src/infrastructure/orchestration/postgres-orchestration.repository.ts`
 * 里的 `listExecutions` / `insertExecution` / `bindTemporalRun`。
 *
 * ## 为什么执行态镜像单独一个文件
 *
 * `orchestration_executions` 的行由**两个进程**共同触碰：`apps/api` 在提交时**创建**，
 * `apps/orchestrator-service`（Temporal worker）随后**回写**节点态与终态。
 * 两边的写入语义不同，因此这里的断言重点也不同：
 *
 *   - `insertExecution` 必须是**幂等建行**（冲突时不覆盖已有执行事实）；
 *   - `bindTemporalRun` 只回写编排行上的 Temporal 关联，不碰执行镜像。
 *
 * ## 用例编号
 *
 * `TC-ORC-REPO-23` ~ `TC-ORC-REPO-34`（本文件）。
 *
 * 编号写在**每条 `it` 的标题开头**，一条用例一个号，方便逐条追溯。
 * 同一个编号**只出现在一个文件里**——跨文件不重复，是门禁的硬要求。
 */

import type { Pool } from "pg";
import { ERROR_CODES } from "@agentvisor/protocol";

import { PostgresOrchestrationRepository } from "../../src/infrastructure/orchestration/postgres-orchestration.repository";
import { FakePool, FIXTURE, requestContext } from "../support/fakes";
import type { OrchestrationExecutionInsert } from "../../src/application/orchestration/orchestration.repository";
import type { SqlScriptEntry } from "../support/fakes";

/** 编排 id（`orc_` + 26 位 ULID）。 */
const ORC_ID = "orc_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 执行 id（`exec_` + 26 位 ULID）。 */
const EXECUTION_ID = "exec_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/**
 * 一行 `orchestration_executions` 的数据库形状。
 *
 * 缺省取"全 null"——覆盖 `?? undefined` / `?? {}` / `?? []` 的左分支；
 * `overrides` 用来覆盖右分支。
 */
function executionRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: EXECUTION_ID,
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    orchestration_id: ORC_ID,
    temporal_run_id: "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    status: "running",
    trace_id: null,
    inputs: null,
    outputs: null,
    error_code: null,
    error_message: null,
    node_states: null,
    started_at: "2026-12-24T08:00:00.000Z",
    finished_at: null,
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

/** 造一条「提交执行」时写入镜像行的入参。 */
function executionInsert(
  overrides: Partial<OrchestrationExecutionInsert> = {},
): OrchestrationExecutionInsert {
  return {
    id: EXECUTION_ID,
    orchestration_id: ORC_ID,
    temporal_run_id: "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    inputs: { a: 1 },
    started_at: "2026-12-24T08:00:00.000Z",
    ...overrides,
  };
}

describe("编排执行态镜像仓储（PostgreSQL）", () => {
  const ctx = requestContext();

  describe("执行记录列表", () => {
    it("TC-ORC-REPO-23 返回条目与总数（count 列是字符串，按 Number 归一）", async () => {
      const { repository } = createRepository([
        { contains: "ORDER BY started_at DESC", rows: [executionRow()] },
        { contains: "count(*)", rows: [{ total: "3" }] },
      ]);

      const page = await repository.listExecutions(ctx, ORC_ID, 1, 20);

      expect(page.total).toBe(3);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]?.id).toBe(EXECUTION_ID);
    });

    it("TC-ORC-REPO-24 count 查询没有行 → 总数兜底为 0", async () => {
      const { repository } = createRepository([
        { contains: "ORDER BY started_at DESC", rows: [] },
        { contains: "count(*)", rows: [] },
      ]);

      const page = await repository.listExecutions(ctx, ORC_ID, 1, 20);

      expect(page.total).toBe(0);
      expect(page.items).toEqual([]);
    });

    it("TC-ORC-REPO-25 空列映射成 undefined / 空集合（不是 null）", async () => {
      const { repository } = createRepository([
        { contains: "ORDER BY started_at DESC", rows: [executionRow()] },
        { contains: "count(*)", rows: [{ total: "1" }] },
      ]);

      const page = await repository.listExecutions(ctx, ORC_ID, 1, 20);
      const entry = page.items[0];

      expect(entry?.trace_id).toBeUndefined();
      expect(entry?.outputs).toBeUndefined();
      expect(entry?.error_code).toBeUndefined();
      expect(entry?.error_message).toBeUndefined();
      expect(entry?.finished_at).toBeUndefined();
      expect(entry?.inputs).toEqual({});
      expect(entry?.node_states).toEqual([]);
    });

    it("TC-ORC-REPO-26 有值的列原样透传（终态执行记录）", async () => {
      const { repository } = createRepository([
        {
          contains: "ORDER BY started_at DESC",
          rows: [
            executionRow({
              status: "failed",
              trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
              inputs: { a: 1 },
              outputs: { b: 2 },
              error_code: ERROR_CODES.AGENT_TIMEOUT,
              error_message: "下游超时",
              node_states: [{ node_id: "start", status: "failed" }],
              finished_at: "2026-12-24T09:00:00.000Z",
            }),
          ],
        },
        { contains: "count(*)", rows: [{ total: "1" }] },
      ]);

      const entry = (await repository.listExecutions(ctx, ORC_ID, 1, 20)).items[0];

      expect(entry?.status).toBe("failed");
      expect(entry?.trace_id).toBe("tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
      expect(entry?.inputs).toEqual({ a: 1 });
      expect(entry?.outputs).toEqual({ b: 2 });
      expect(entry?.error_code).toBe(ERROR_CODES.AGENT_TIMEOUT);
      expect(entry?.error_message).toBe("下游超时");
      expect(entry?.node_states).toHaveLength(1);
      expect(entry?.finished_at).toBe("2026-12-24T09:00:00.000Z");
    });

    it("TC-ORC-REPO-27 每条 SQL 都带 tenant_id / project_id / orchestration_id 条件", async () => {
      const { repository, pool } = createRepository([
        { contains: "ORDER BY started_at DESC", rows: [] },
        { contains: "count(*)", rows: [{ total: "0" }] },
      ]);

      await repository.listExecutions(ctx, ORC_ID, 1, 20);

      const queries = pool.businessQueries();
      expect(queries).toHaveLength(2);
      for (const query of queries) {
        expect(query.sql).toContain("tenant_id = $1");
        expect(query.sql).toContain("project_id = $2");
        expect(query.sql).toContain("orchestration_id = $3");
      }
    });

    it("TC-ORC-REPO-28 分页参数被推进参数数组（LIMIT / OFFSET 靠占位符）", async () => {
      const { repository, pool } = createRepository([
        { contains: "ORDER BY started_at DESC", rows: [] },
        { contains: "count(*)", rows: [{ total: "0" }] },
      ]);

      await repository.listExecutions(ctx, ORC_ID, 2, 5);

      const listQuery = pool.businessQueries()[0];
      expect(listQuery?.params).toEqual([FIXTURE.tenant_id, FIXTURE.project_id, ORC_ID, 5, 5]);
      expect(listQuery?.sql).toContain("LIMIT $4 OFFSET $5");
    });
  });

  describe("创建执行镜像行", () => {
    it("TC-ORC-REPO-29 插入成功 → 返回映射后的记录", async () => {
      const { repository } = createRepository([
        { contains: "INSERT INTO orchestration_executions", rows: [executionRow()] },
      ]);

      const entry = await repository.insertExecution(ctx, executionInsert());

      expect(entry.id).toBe(EXECUTION_ID);
      expect(entry.orchestration_id).toBe(ORC_ID);
      expect(entry.status).toBe("running");
    });

    it("TC-ORC-REPO-30 建行走 upsert 语义（冲突时不覆盖已有的执行事实）", async () => {
      const { repository, pool } = createRepository([
        { contains: "INSERT INTO orchestration_executions", rows: [executionRow()] },
      ]);

      await repository.insertExecution(ctx, executionInsert());

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain(
        "ON CONFLICT (id) DO UPDATE SET id = orchestration_executions.id",
      );
    });

    it("TC-ORC-REPO-31 入参被原样写进行里（trace_id / inputs 缺省分别写成 NULL 与空对象）", async () => {
      const { repository, pool } = createRepository([
        { contains: "INSERT INTO orchestration_executions", rows: [executionRow()] },
      ]);

      await repository.insertExecution(ctx, executionInsert({ trace_id: undefined }));

      const query = pool.businessQueries()[0];
      expect(query?.params).toEqual([
        EXECUTION_ID,
        FIXTURE.tenant_id,
        FIXTURE.project_id,
        ORC_ID,
        "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        null,
        JSON.stringify({ a: 1 }),
        "2026-12-24T08:00:00.000Z",
      ]);

      // `inputs` 在类型上是必填的，但仓储是**入口防线**：调用方漏传时写空对象，
      // 好过写 NULL——JSONB 列读回来还是 `{}` 而不是 null。
      await repository.insertExecution(
        ctx,
        executionInsert({ inputs: undefined as unknown as Record<string, unknown> }),
      );

      expect(pool.businessQueries()[1]?.params[6]).toBe("{}");
    });

    it("TC-ORC-REPO-32 插入后读不到行 → 50001 INTERNAL_ERROR（不是静默返回空）", async () => {
      const { repository } = createRepository([
        { contains: "INSERT INTO orchestration_executions", rows: [] },
      ]);

      const error = await repository
        .insertExecution(ctx, executionInsert())
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: ERROR_CODES.INTERNAL_ERROR });
    });
  });

  describe("回写 Temporal 关联", () => {
    it("TC-ORC-REPO-33 回写编排行上的 workflow / run / 上次执行态", async () => {
      const { repository, pool } = createRepository([
        { contains: "SET temporal_workflow_id", rows: [], rowCount: 1 },
      ]);

      await repository.bindTemporalRun(ctx, ORC_ID, {
        workflow_id: "demo__1.0.0__exec_1",
        run_id: "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        execution_id: EXECUTION_ID,
      });

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("last_execution_status = 'running'");
      expect(query?.params).toEqual([
        FIXTURE.tenant_id,
        FIXTURE.project_id,
        ORC_ID,
        "demo__1.0.0__exec_1",
        "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        EXECUTION_ID,
      ]);
    });

    it("TC-ORC-REPO-34 回写按 tenant_id + project_id + id 定位（不写执行镜像表）", async () => {
      const { repository, pool } = createRepository([
        { contains: "SET temporal_workflow_id", rows: [], rowCount: 1 },
      ]);

      await repository.bindTemporalRun(ctx, ORC_ID, {
        workflow_id: "w",
        run_id: "r",
        execution_id: EXECUTION_ID,
      });

      const query = pool.businessQueries()[0];
      expect(query?.sql).toContain("tenant_id = $1");
      expect(query?.sql).toContain("project_id = $2");
      expect(query?.sql).toContain("AND id = $3");
      expect(query?.sql).not.toContain("orchestration_executions");
    });
  });
});

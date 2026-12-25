/**
 * 异步任务切片的 PostgreSQL 仓储 —— SQL 纪律与分支逻辑。
 *
 * 覆盖的契约：
 *   - ES-56：每条 SQL 都显式带 `tenant_id` 条件；
 *   - ES-54：禁止 `SELECT *`；
 *   - C-10 / C-11：事务内设置 `app.tenant_id`，与事务边界同生命周期；
 *   - 乐观锁：任务状态迁移带 `status = ANY(...)` 条件；
 *   - AI-02：任务归属反查（C 类路径不带 `project_id`，服务端必须反查）。
 *
 * 用例编号：TC-RUNTIME-REPO-6 ~ TC-RUNTIME-REPO-9。
 *
 * ## 为什么不连真库
 *
 * SQL 的**可执行性**由 `docs/data/ddl-smoke-test.sql`（M0-8 门禁）在真
 * PostgreSQL 16 上验证；这里负责的是"**这条 SQL 问对了没有**"——
 * 租户条件在不在、乐观锁条件在不在、列数与占位符数是否一致。
 * 这些用假连接池断言最直接。
 */

import type { Pool } from "pg";
import {
  FakePool,
  FIXTURE,
  requestContext,
  setConfigCalls,
  sqlPlaceholderIndices,
} from "@agentvisor/test-utils/testing";

import type { TaskRecord } from "../src/application/task.repository";
import {
  PostgresTaskRepository,
  PostgresTaskScopeResolver,
} from "../src/infrastructure/postgres-task.repository";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

/**
 * 数一条 `INSERT INTO <表> (<列…>)` 的**列数**。
 *
 * 与占位符个数、参数个数三者必须相等——少一个 PostgreSQL 报
 * `INSERT has more expressions than target columns`，多一个报
 * `INSERT has more target columns than expressions`。两种都**只有真库才暴露**。
 *
 * 本仓库真踩过一次：`tasks` 的 INSERT 有 21 列 / 21 个参数，却写了 22 个占位符。
 */
function countInsertColumns(sql: string): number {
  const match = /INSERT\s+INTO\s+\w+\s*\(([^)]*)\)/i.exec(sql);
  if (match === null) {
    return -1;
  }
  return (match[1] ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0).length;
}

/** 造一条任务记录。 */
function taskRow(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    task_id: "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    tenant_id: FIXTURE.tenant_id,
    call_id: undefined,
    project_id: FIXTURE.project_id,
    deployment_id: FIXTURE.deployment_id,
    agent_id: FIXTURE.agent_id,
    version_id: FIXTURE.version_id,
    capability: "review",
    caller_id: FIXTURE.subject,
    status: "pending",
    progress: 0,
    result: null,
    error_code: undefined,
    error_message: undefined,
    cancel_failed: false,
    trace_id: CTX.trace_id,
    request_id: CTX.request_id,
    request_payload: { capability: "review", input: {} },
    created_at: "2026-12-12T09:00:00.000Z",
    updated_at: "2026-12-12T09:00:00.000Z",
    finished_at: undefined,
    ...overrides,
  };
}

describe("TC-RUNTIME-REPO-6 任务落库", () => {
  it("create 写入 tasks 行", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.create(CTX, taskRow());

    const query = pool.businessQueries()[0];
    expect(query?.sql).toContain("INSERT INTO tasks");
    expect(query?.params).toContain(FIXTURE.tenant_id);
    expect(query?.params).toContain("tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
  });

  it("INSERT 的列数 === 占位符数 === 参数数（少写/多写占位符只有真库才炸）", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.create(CTX, taskRow());

    const query = pool.businessQueries()[0];
    const sql = query?.sql ?? "";
    const columns = countInsertColumns(sql);
    const placeholders = sqlPlaceholderIndices(sql).length;
    expect(columns).toBeGreaterThan(0);
    expect(columns).toBe(placeholders);
    expect(placeholders).toBe(query?.params.length ?? -1);
  });

  it("事务里设了租户上下文（FORCE ROW LEVEL SECURITY 下必需）", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.findById(CTX, "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8");

    const configs = setConfigCalls(pool);
    expect(configs.map((config) => config.name)).toContain("app.tenant_id");
    expect(configs.find((config) => config.name === "app.tenant_id")?.value).toBe(
      FIXTURE.tenant_id,
    );
  });
});

describe("TC-RUNTIME-REPO-7 任务读取", () => {
  it("按 id 取到任务并映射成领域记录", async () => {
    const pool = new FakePool([
      {
        contains: "FROM tasks",
        rows: [
          {
            id: "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
            tenant_id: FIXTURE.tenant_id,
            call_id: null,
            project_id: FIXTURE.project_id,
            deployment_id: FIXTURE.deployment_id,
            agent_id: FIXTURE.agent_id,
            version_id: FIXTURE.version_id,
            capability: "review",
            caller_id: FIXTURE.subject,
            status: "running",
            progress: 45,
            result: null,
            error_code: null,
            error_message: null,
            cancel_failed: false,
            trace_id: CTX.trace_id,
            request_id: CTX.request_id,
            request_payload: { capability: "review", input: {} },
            created_at: "2026-12-12T10:00:00.000Z",
            updated_at: "2026-12-12T10:00:05.000Z",
            finished_at: null,
          },
        ],
      },
    ]);
    const repository = new PostgresTaskRepository(asPool(pool));

    const task = await repository.findById(CTX, "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8");

    expect(task?.status).toBe("running");
    expect(task?.progress).toBe(45);
    expect(task?.call_id).toBeUndefined();
    expect(task?.finished_at).toBeUndefined();
    expect(task?.request_payload).toEqual({ capability: "review", input: {} });
  });

  it("查不到 → null", async () => {
    const repository = new PostgresTaskRepository(asPool(new FakePool()));
    expect(await repository.findById(CTX, "tsk_missing")).toBeNull();
  });
});

describe("TC-RUNTIME-REPO-8 任务状态迁移的乐观锁", () => {
  it("UPDATE 带 status = ANY(...) 条件", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8", ["pending"], {
      status: "running",
    });

    const sql = pool.businessQueries()[0]?.sql ?? "";
    expect(sql).toContain("UPDATE tasks");
    expect(sql).toContain("status = ANY");
  });

  it("命中一行 → true；未命中 → false", async () => {
    const hit = new PostgresTaskRepository(
      asPool(new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }])),
    );
    expect(await hit.transition(CTX, "tsk_1", ["pending"], { status: "running" })).toBe(true);

    const miss = new PostgresTaskRepository(
      asPool(new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 0 }])),
    );
    expect(await miss.transition(CTX, "tsk_1", ["pending"], { status: "running" })).toBe(false);
  });
});

describe("TC-RUNTIME-REPO-9 任务归属反查", () => {
  it("查到 → 返回 project_id；查不到 → null", async () => {
    const pool = new FakePool([
      {
        contains: "FROM tasks",
        rows: [{ id: "tsk_1", project_id: FIXTURE.project_id, tenant_id: FIXTURE.tenant_id }],
      },
    ]);
    const resolver = new PostgresTaskScopeResolver(asPool(pool));

    const scope = await resolver.resolveScope(CTX, "tsk_1");
    expect(scope?.project_id).toBe(FIXTURE.project_id);

    const empty = new PostgresTaskScopeResolver(asPool(new FakePool()));
    expect(await empty.resolveScope(CTX, "tsk_1")).toBeNull();
  });
});

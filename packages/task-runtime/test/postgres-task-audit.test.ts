/**
 * 异步任务切片的审计留痕（OI-08 → C-146 裁决落地；OI-09 → C-151 裁决落地）。
 *
 * 覆盖的契约：
 *   - A-03：审计与业务写**同一个事务**——审计写失败 → 任务行一起回滚；
 *   - A-01：`task.create` / `task.cancel` / `task.finish` 三个动作必须 100% 留痕；
 *   - §6（`docs/platform/audit-events.md`）：`task.*` 的 `detail` 键集合**恰好**是
 *     `task_status` / `error_code` 两个；
 *   - A-42：取不到的值写 `null`，不省略键；
 *   - 「没有变更就没有事件」：乐观锁未命中 ⇒ 状态没变 ⇒ **不写**审计
 *     （与 `deployment.enable` 的"目标态幂等命中时不写审计"同一口径）；
 *   - C-151：`task.finish` 覆盖**执行侧**达成的三种终态（`succeeded` / `failed` /
 *     `timeout`），与 `task.cancel`（`canceled`）**不重叠**。
 *
 * 用例编号：TC-AUDIT-TASK-1 ~ TC-AUDIT-TASK-8（每个编号是一组断言，组名在 `describe` 标题上）。
 */

import type { Pool } from "pg";
import { ERROR_CODES } from "@agentvisor/protocol";
import { FakePool, FIXTURE, requestContext } from "@agentvisor/test-utils/testing";

import type { TaskRecord } from "../src/application/task.repository";
import { PostgresTaskRepository } from "../src/infrastructure/postgres-task.repository";

const CTX = requestContext();

function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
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

/** 取出审计那条 INSERT 的参数。 */
function auditParams(pool: FakePool): readonly unknown[] {
  const query = pool
    .businessQueries()
    .find((item) => item.sql.includes("INSERT INTO audit_events"));
  return query?.params ?? [];
}

/** 审计的 `detail`（第 10 个参数，JSONB）。 */
function auditDetail(pool: FakePool): Record<string, unknown> {
  const params = auditParams(pool);
  const raw = params[9];
  return typeof raw === "string" ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

/** 全部审计行的动作名（一次迁移最多写一条，用来断言"没有多写"）。 */
function auditActions(pool: FakePool): string[] {
  return pool
    .businessQueries()
    .filter((item) => item.sql.includes("INSERT INTO audit_events"))
    .map((item) => (typeof item.params[5] === "string" ? item.params[5] : ""));
}

describe("TC-AUDIT-TASK-1 task.create 与任务行同事务", () => {
  it("create 之后既有 tasks 行、也有 audit_events 行", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.create(CTX, taskRow());

    const sqls = pool.businessQueries().map((item) => item.sql);
    expect(sqls.some((sql) => sql.includes("INSERT INTO tasks"))).toBe(true);
    expect(sqls.some((sql) => sql.includes("INSERT INTO audit_events"))).toBe(true);
  });

  it("两条 INSERT 在**同一个事务**里（BEGIN / COMMIT 之间）", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.create(CTX, taskRow());

    const kinds = pool.recorded.map((query) => query.sql.trim().toUpperCase());
    const begin = kinds.indexOf("BEGIN");
    const commit = kinds.indexOf("COMMIT");
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(commit).toBeGreaterThan(begin);
    const auditIndex = pool.recorded.findIndex((query) =>
      query.sql.includes("INSERT INTO audit_events"),
    );
    const taskIndex = pool.recorded.findIndex((query) => query.sql.includes("INSERT INTO tasks"));
    expect(taskIndex).toBeGreaterThan(begin);
    expect(auditIndex).toBeGreaterThan(taskIndex);
    expect(auditIndex).toBeLessThan(commit);
  });

  it("审计写失败 → 任务行一起回滚（A-03）", async () => {
    const pool = new FakePool([
      { contains: "INSERT INTO audit_events", rows: [], error: new Error("审计写入失败") },
    ]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await expect(repository.create(CTX, taskRow())).rejects.toThrow("审计写入失败");
    // 回滚发生 → 事务以 ROLLBACK 收尾，业务行没有留在库里。
    const kinds = pool.recorded.map((query) => query.sql.trim().toUpperCase());
    expect(kinds).toContain("ROLLBACK");
    expect(kinds).not.toContain("COMMIT");
  });
});

describe("TC-AUDIT-TASK-2 task.create 的动作与详情", () => {
  it("动作是 task.create，资源类型是 task，资源 id 是任务 id", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.create(CTX, taskRow());

    const params = auditParams(pool);
    expect(params[5]).toBe("task.create");
    expect(params[6]).toBe("task");
    expect(params[7]).toBe("tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
  });

  it("detail 恰好两个键：task_status / error_code（§6 闭集）", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.create(CTX, taskRow());

    const detail = auditDetail(pool);
    expect(Object.keys(detail).sort()).toEqual(["error_code", "task_status"]);
    expect(detail["task_status"]).toBe("pending");
  });

  it("没有错误码时写 null 而不是省略键（A-42）", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.create(CTX, taskRow({ error_code: undefined }));

    expect(auditDetail(pool)["error_code"]).toBeNull();
  });

  it("带错误码时按原值写", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.create(CTX, taskRow({ error_code: 20005 }));

    expect(auditDetail(pool)["error_code"]).toBe(20005);
  });
});

describe("TC-AUDIT-TASK-3 task.cancel 只在真的迁到 canceled 时写", () => {
  it("迁移成功 → 写 task.cancel", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["pending", "running"], { status: "canceled" });

    expect(auditParams(pool)[5]).toBe("task.cancel");
  });

  it("乐观锁未命中 → **不写**审计（没有状态变更就没有事件）", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 0 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    const applied = await repository.transition(CTX, "tsk_1", ["pending", "running"], {
      status: "canceled",
    });

    expect(applied).toBe(false);
    expect(auditParams(pool)).toHaveLength(0);
  });

  it("迁到 running（不是 canceled）→ 不写 task.cancel", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["pending"], { status: "running" });

    expect(auditParams(pool)).toHaveLength(0);
  });
});

describe("TC-AUDIT-TASK-4 task.cancel 的详情", () => {
  it("detail 恰好两个键，task_status 是 canceled，error_code 为 null", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["pending", "running"], { status: "canceled" });

    const detail = auditDetail(pool);
    expect(Object.keys(detail).sort()).toEqual(["error_code", "task_status"]);
    expect(detail["task_status"]).toBe("canceled");
    expect(detail["error_code"]).toBeNull();
  });

  it("资源 id 是被取消的任务 id，资源类型是 task", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_42", ["pending"], { status: "canceled" });

    const params = auditParams(pool);
    expect(params[6]).toBe("task");
    expect(params[7]).toBe("tsk_42");
  });
});

describe("TC-AUDIT-TASK-5 审计行的租户与执行者", () => {
  it("租户取自 ctx，执行者类型按审计表的取值域映射", async () => {
    const pool = new FakePool();
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.create(CTX, taskRow());

    const params = auditParams(pool);
    expect(params[1]).toBe(FIXTURE.tenant_id);
    expect(params[2]).toBe(FIXTURE.project_id);
    expect(params[3]).toBe(FIXTURE.subject);
    expect(params[4]).toBe("user");
  });
});

describe("TC-AUDIT-TASK-6 task.finish 只在真的迁到执行侧终态时写", () => {
  it("迁到 succeeded → 写 task.finish", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["running"], { status: "succeeded" });

    expect(auditParams(pool)[5]).toBe("task.finish");
  });

  it("迁到 failed → 写 task.finish", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["running"], {
      status: "failed",
      error_code: 20005,
    });

    expect(auditParams(pool)[5]).toBe("task.finish");
  });

  it("迁到 timeout → 写 task.finish", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["pending", "running"], {
      status: "timeout",
      error_code: ERROR_CODES.TASK_TIMEOUT,
    });

    expect(auditParams(pool)[5]).toBe("task.finish");
  });

  it("乐观锁未命中 → **不写**审计（没有状态变更就没有事件）", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 0 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    const applied = await repository.transition(CTX, "tsk_1", ["running"], {
      status: "succeeded",
    });

    expect(applied).toBe(false);
    expect(auditActions(pool)).toEqual([]);
  });

  it("迁到 running（非终态）→ 不写 task.finish", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["pending"], { status: "running" });

    expect(auditActions(pool)).toEqual([]);
  });

  it("迁到 canceled → 写的是 task.cancel，**不是** task.finish（两者不重叠）", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["pending", "running"], { status: "canceled" });

    expect(auditActions(pool)).toEqual(["task.cancel"]);
  });

  it("只改 progress（不带 status）→ 不写任何审计", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["running"], { progress: 50 });

    expect(auditActions(pool)).toEqual([]);
  });
});

describe("TC-AUDIT-TASK-7 task.finish 的详情", () => {
  it("detail 恰好两个键：task_status / error_code（§6 闭集）", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["running"], { status: "succeeded" });

    const detail = auditDetail(pool);
    expect(Object.keys(detail).sort()).toEqual(["error_code", "task_status"]);
    expect(detail["task_status"]).toBe("succeeded");
  });

  it("成功终态没有错误码 → 写 null 而不是省略键（A-42）", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["running"], { status: "succeeded" });

    const detail = auditDetail(pool);
    expect(detail["error_code"]).toBeNull();
    expect(Object.keys(detail)).toContain("error_code");
  });

  it("失败终态按原值写错误码", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["running"], {
      status: "failed",
      error_code: 20005,
    });

    const detail = auditDetail(pool);
    expect(detail["task_status"]).toBe("failed");
    expect(detail["error_code"]).toBe(20005);
  });

  it("超时终态写 30009", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["pending", "running"], {
      status: "timeout",
      error_code: ERROR_CODES.TASK_TIMEOUT,
    });

    expect(auditDetail(pool)["error_code"]).toBe(ERROR_CODES.TASK_TIMEOUT);
  });

  it("资源类型是 task、资源 id 是任务 id", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_42", ["running"], { status: "succeeded" });

    const params = auditParams(pool);
    expect(params[6]).toBe("task");
    expect(params[7]).toBe("tsk_42");
  });
});

describe("TC-AUDIT-TASK-8 task.finish 与任务行同事务、执行者是系统", () => {
  it("状态更新与审计 INSERT 在同一个事务里（BEGIN / COMMIT 之间）", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["running"], { status: "succeeded" });

    const kinds = pool.recorded.map((query) => query.sql.trim().toUpperCase());
    const begin = kinds.indexOf("BEGIN");
    const commit = kinds.indexOf("COMMIT");
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(commit).toBeGreaterThan(begin);
    const updateIndex = pool.recorded.findIndex((query) => query.sql.includes("UPDATE tasks"));
    const auditIndex = pool.recorded.findIndex((query) =>
      query.sql.includes("INSERT INTO audit_events"),
    );
    expect(updateIndex).toBeGreaterThan(begin);
    expect(auditIndex).toBeGreaterThan(updateIndex);
    expect(auditIndex).toBeLessThan(commit);
  });

  it("审计写失败 → 回滚（A-03）", async () => {
    const pool = new FakePool([
      { contains: "UPDATE tasks", rows: [], rowCount: 1 },
      { contains: "INSERT INTO audit_events", rows: [], error: new Error("审计写入失败") },
    ]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await expect(
      repository.transition(CTX, "tsk_1", ["running"], { status: "succeeded" }),
    ).rejects.toThrow("审计写入失败");
    const kinds = pool.recorded.map((query) => query.sql.trim().toUpperCase());
    expect(kinds).toContain("ROLLBACK");
    expect(kinds).not.toContain("COMMIT");
  });

  it("执行者是平台内部服务 → actor_type = system", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));
    const internal = requestContext({
      principal_type: "internal",
      subject: "task-poller",
      roles: [],
    });

    await repository.transition(internal, "tsk_1", ["running"], { status: "succeeded" });

    const params = auditParams(pool);
    expect(params[3]).toBe("task-poller");
    expect(params[4]).toBe("system");
  });

  it("租户与项目取自执行上下文", async () => {
    const pool = new FakePool([{ contains: "UPDATE tasks", rows: [], rowCount: 1 }]);
    const repository = new PostgresTaskRepository(asPool(pool));

    await repository.transition(CTX, "tsk_1", ["running"], { status: "succeeded" });

    const params = auditParams(pool);
    expect(params[1]).toBe(FIXTURE.tenant_id);
    expect(params[2]).toBe(FIXTURE.project_id);
  });
});

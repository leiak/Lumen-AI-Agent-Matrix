/**
 * 编排写入侧仓储的持久化测试：
 *   - `PostgresOrchestrationCallRecordRepository`（`call_records` 写入）；
 *   - `PostgresOrchestrationExecutionMirrorRepository`（`orchestration_executions` 回写）。
 *
 * 覆盖的契约：
 *   - C-10：租户 id **取自 `ctx`**，不取自入参（入参里的租户 id 是不可信输入）；
 *   - ES-54：显式列清单，插入同样禁止 `INSERT INTO … VALUES` 的省略写法；
 *   - 可空列落 `NULL`，不落字符串——`NULL` 与"空字符串"在统计口径上必须可区分；
 *   - `node_states` 是**全量覆盖**不是追加；
 *   - 终态回写同时同步编排行（`last_execution_id` / `last_execution_status`）；
 *   - 回写时镜像行不存在 ⇒ **静默跳过**并返回 `false`。
 *
 * 用例编号：TC-ORC-MIR-1 ~ TC-ORC-MIR-11。
 */

import { PostgresOrchestrationCallRecordRepository } from "../src/infrastructure/postgres-call-record.repository";
import { PostgresOrchestrationExecutionMirrorRepository } from "../src/infrastructure/postgres-execution-mirror.repository";
import type { OrchestrationCallRecordEntry } from "../src/application/call-record.repository";
import type { OrchestrationNodeState } from "../src/domain/execution";
import { asPool, FakePool, FIXTURE, requestContext } from "./support/pg-fakes";

/** 一条完整的调用记录。 */
function callEntry(
  overrides: Partial<OrchestrationCallRecordEntry> = {},
): OrchestrationCallRecordEntry {
  return {
    call_id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    tenant_id: "tnt_OTHER_NOT_TRUSTED",
    project_id: FIXTURE.project_id,
    environment_id: FIXTURE.environment_id,
    deployment_id: FIXTURE.deployment_id,
    agent_id: FIXTURE.agent_id,
    version_id: FIXTURE.version_id,
    capability: "run",
    caller_id: `orchestration:${FIXTURE.orchestration_id}`,
    call_kind: "orchestration",
    result: "success",
    biz_code: undefined,
    http_status: 200,
    duration_ms: 42,
    hit_weight: 100,
    input_size: 128,
    output_size: 256,
    error_message: undefined,
    trace_id: FIXTURE.trace_id,
    request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
    started_at: "2026-12-24T08:00:00.000Z",
    finished_at: "2026-12-24T08:00:00.042Z",
    meta: { node_id: "n1" },
    ...overrides,
  };
}

/** 一条节点态。 */
function nodeState(nodeId: string): OrchestrationNodeState {
  return {
    node_id: nodeId,
    status: "succeeded",
    started_at: "2026-12-24T08:00:00.000Z",
    finished_at: "2026-12-24T08:00:01.000Z",
  };
}

describe("编排调用记录仓储", () => {
  const ctx = requestContext();

  it("TC-ORC-MIR-1 写入一条调用记录，租户 id 取自 ctx 而不是入参", async () => {
    const pool = new FakePool([]);
    const repository = new PostgresOrchestrationCallRecordRepository(asPool(pool));

    await repository.insert(ctx, callEntry());

    const sql = pool.businessQueries()[0];
    expect(sql?.sql).toContain("INSERT INTO call_records");
    expect(sql?.sql).not.toMatch(/INSERT\s+INTO\s+call_records\s+VALUES/i);
    expect(sql?.params[0]).toBe(FIXTURE.tenant_id);
    expect(sql?.params).not.toContain("tnt_OTHER_NOT_TRUSTED");
  });

  it("TC-ORC-MIR-2 可空列落 NULL 而不是字符串", async () => {
    const pool = new FakePool([]);
    const repository = new PostgresOrchestrationCallRecordRepository(asPool(pool));

    await repository.insert(
      ctx,
      callEntry({
        caller_id: undefined,
        biz_code: undefined,
        http_status: undefined,
        duration_ms: undefined,
        hit_weight: undefined,
        input_size: undefined,
        output_size: undefined,
        error_message: undefined,
        finished_at: undefined,
      }),
    );

    const params = pool.businessQueries()[0]?.params ?? [];
    // caller_id / biz_code / http_status / duration_ms / hit_weight /
    // input_size / output_size / error_message / finished_at 全部落 NULL。
    for (const index of [10, 13, 14, 15, 16, 17, 18, 19, 21]) {
      expect(params[index]).toBeNull();
    }
    expect(params[22]).toBe(JSON.stringify({ node_id: "n1" }));
  });

  it("TC-ORC-MIR-3 有值的可空列原样写入", async () => {
    const pool = new FakePool([]);
    const repository = new PostgresOrchestrationCallRecordRepository(asPool(pool));

    await repository.insert(ctx, callEntry());

    const params = pool.businessQueries()[0]?.params ?? [];
    expect(params[10]).toBe(`orchestration:${FIXTURE.orchestration_id}`);
    expect(params[14]).toBe(200);
    expect(params[16]).toBe(100);
    expect(params[21]).toBe("2026-12-24T08:00:00.042Z");
  });

  it("TC-ORC-MIR-4 SQL 显式带 tenant_id 条件且列数与占位符一致", async () => {
    const pool = new FakePool([]);
    const repository = new PostgresOrchestrationCallRecordRepository(asPool(pool));

    await repository.insert(ctx, callEntry());

    const sql = pool.businessQueries()[0];
    expect(sql?.sql).toContain("tenant_id, id, trace_id");
    // 假连接池自己会核对占位符与参数个数（不一致时立刻抛错）。
    expect(sql?.params).toHaveLength(23);
  });
});

describe("编排执行态镜像仓储", () => {
  const ctx = requestContext();

  it("TC-ORC-MIR-5 begin 走幂等 upsert 且**不覆盖**已有列", async () => {
    const pool = new FakePool([]);
    const repository = new PostgresOrchestrationExecutionMirrorRepository(asPool(pool));

    await repository.begin(ctx, {
      execution_id: FIXTURE.execution_id,
      orchestration_id: FIXTURE.orchestration_id,
      temporal_run_id: "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      trace_id: FIXTURE.trace_id,
      inputs: { a: 1 },
      started_at: "2026-12-24T08:00:00.000Z",
    });

    const sql = pool.businessQueries()[0];
    expect(sql?.sql).toContain("ON CONFLICT (id) DO UPDATE SET id = orchestration_executions.id");
    expect(sql?.sql).toContain("'running'");
    expect(sql?.params).toEqual([
      FIXTURE.execution_id,
      FIXTURE.tenant_id,
      FIXTURE.project_id,
      FIXTURE.orchestration_id,
      "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      FIXTURE.trace_id,
      JSON.stringify({ a: 1 }),
      "2026-12-24T08:00:00.000Z",
    ]);
  });

  it("TC-ORC-MIR-6 节点态回写是**全量覆盖**（按 node_id）", async () => {
    const pool = new FakePool([{ contains: "SET node_states", rows: [], rowCount: 1 }]);
    const repository = new PostgresOrchestrationExecutionMirrorRepository(asPool(pool));

    const states = [nodeState("n1"), nodeState("n2")];
    const written = await repository.writeNodeStates(ctx, FIXTURE.execution_id, states);

    expect(written).toBe(true);
    const sql = pool.businessQueries()[0];
    expect(sql?.sql).toContain("node_states = $4::jsonb");
    expect(sql?.params[3]).toBe(JSON.stringify(states));
  });

  it("TC-ORC-MIR-7 镜像行不存在 → 静默跳过并返回 false", async () => {
    const pool = new FakePool([{ contains: "SET node_states", rows: [], rowCount: 0 }]);
    const repository = new PostgresOrchestrationExecutionMirrorRepository(asPool(pool));

    const written = await repository.writeNodeStates(ctx, FIXTURE.execution_id, [nodeState("n1")]);

    expect(written).toBe(false);
  });

  it("TC-ORC-MIR-8 终态回写成功 ⇒ 同步编排行", async () => {
    const pool = new FakePool([
      { contains: "UPDATE orchestration_executions", rows: [], rowCount: 1 },
      { contains: "UPDATE orchestrations", rows: [], rowCount: 1 },
    ]);
    const repository = new PostgresOrchestrationExecutionMirrorRepository(asPool(pool));

    const finished = await repository.finish(ctx, {
      execution_id: FIXTURE.execution_id,
      orchestration_id: FIXTURE.orchestration_id,
      status: "completed",
      outputs: { result: 42 },
      error_code: undefined,
      error_message: undefined,
      node_states: [nodeState("n1")],
      finished_at: "2026-12-24T08:00:05.000Z",
    });

    expect(finished).toBe(true);
    const queries = pool.businessQueries();
    expect(queries).toHaveLength(2);
    expect(queries[1]?.sql).toContain("last_execution_id = $4");
    expect(queries[1]?.params).toEqual([
      FIXTURE.tenant_id,
      FIXTURE.project_id,
      FIXTURE.orchestration_id,
      FIXTURE.execution_id,
      "completed",
    ]);
  });

  it("TC-ORC-MIR-9 终态回写时 outputs 缺省落 NULL、错误字段落 NULL", async () => {
    const pool = new FakePool([
      { contains: "UPDATE orchestration_executions", rows: [], rowCount: 1 },
    ]);
    const repository = new PostgresOrchestrationExecutionMirrorRepository(asPool(pool));

    await repository.finish(ctx, {
      execution_id: FIXTURE.execution_id,
      orchestration_id: FIXTURE.orchestration_id,
      status: "failed",
      outputs: undefined,
      error_code: undefined,
      error_message: undefined,
      node_states: [],
      finished_at: "2026-12-24T08:00:05.000Z",
    });

    const params = pool.businessQueries()[0]?.params ?? [];
    expect(params[4]).toBeNull();
    expect(params[5]).toBeNull();
    expect(params[6]).toBeNull();
    expect(params[7]).toBe("[]");
  });

  it("TC-ORC-MIR-10 终态回写时行不存在 ⇒ 不改编排行，返回 false", async () => {
    const pool = new FakePool([
      { contains: "UPDATE orchestration_executions", rows: [], rowCount: 0 },
    ]);
    const repository = new PostgresOrchestrationExecutionMirrorRepository(asPool(pool));

    const finished = await repository.finish(ctx, {
      execution_id: FIXTURE.execution_id,
      orchestration_id: FIXTURE.orchestration_id,
      status: "completed",
      outputs: { result: 1 },
      error_code: undefined,
      error_message: undefined,
      node_states: [],
      finished_at: "2026-12-24T08:00:05.000Z",
    });

    expect(finished).toBe(false);
    expect(pool.businessQueries()).toHaveLength(1);
  });

  it("TC-ORC-MIR-11 驱动返回 rowCount 为 NULL 时按 0 处理（不当作命中）", async () => {
    const pool = new FakePool([
      { contains: "SET node_states", rows: [], rowCount: null },
      { contains: "UPDATE orchestration_executions", rows: [], rowCount: null },
    ]);
    const repository = new PostgresOrchestrationExecutionMirrorRepository(asPool(pool));

    const written = await repository.writeNodeStates(ctx, FIXTURE.execution_id, []);
    const finished = await repository.finish(ctx, {
      execution_id: FIXTURE.execution_id,
      orchestration_id: FIXTURE.orchestration_id,
      status: "completed",
      outputs: undefined,
      error_code: undefined,
      error_message: undefined,
      node_states: [],
      finished_at: "2026-12-24T08:00:05.000Z",
    });

    expect(written).toBe(false);
    expect(finished).toBe(false);
  });
});

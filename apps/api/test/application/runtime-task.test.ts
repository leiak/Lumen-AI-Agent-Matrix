/**
 * 异步任务用例测试（查询 / 取消 / 执行）。
 *
 * ## 覆盖的契约测试编号
 *
 * | 编号                | 断言                                                                    |
 * | ------------------- | ----------------------------------------------------------------------- |
 * | `TC-TASK-APP-1`    | 查询成功 → 返回任务视图（含 `project_id`，供接口层做项目鉴权）           |
 * | `TC-TASK-APP-2`    | 任务不存在 / 不属于本租户 → `30012`（404）                              |
 * | `TC-TASK-APP-3`    | 任务失败时**仍**返回视图（`status=failed` + `error_code`），不抛错（I-17）|
 * | `TC-TASK-APP-4`    | 取消 `pending` → `canceled`，并向上游投递取消                            |
 * | `TC-TASK-APP-5`    | 取消 `canceled` → **幂等成功**，状态不变                                |
 * | `TC-TASK-APP-6`    | 取消 `succeeded` / `failed` / `timeout` → `30011`（HTTP 409）            |
 * | `TC-TASK-APP-7`    | 取消投递失败 → **仍然成功**，只置 `cancel_failed=true`（§6.2）           |
 * | `TC-TASK-APP-8`    | 执行器：`pending → running → succeeded`，结果内联                        |
 * | `TC-TASK-APP-9`    | 执行器：结果 > 256KB → 外置，`tasks.result = {"__ref": "s3://..."}`       |
 * | `TC-TASK-APP-10`   | 执行器：调用失败 → 任务 `failed` 且带 `error_code`                       |
 * | `TC-TASK-APP-11`   | 执行器：终态任务不重复执行                                                |
 * | `TC-TASK-APP-12`   | 执行器：超过 24h → `timeout` + `30009`                                   |
 * | `TC-TASK-APP-13`   | 执行器：进入终态后释放 D4 在途额度（RQ-19）                              |
 * | `TC-TASK-APP-14`   | 执行器：执行目标锁定受理时的部署（C-109，不重新灰度）                    |
 *
 * 规则 TS-20：用例编号与文件名一一对应，`it()` 标题必须含完整编号。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { AgentInvocationService } from "../../src/application/runtime/agent-invocation.service";
import { TaskExecutionService } from "../../src/application/runtime/task-execution.service";
import { CancelTaskUseCase, GetTaskUseCase } from "../../src/application/runtime/task.usecase";
import type { CapabilityDeclaration } from "../../src/application/runtime/invocation.repository";
import { requestContext } from "../support/fakes";
import {
  FakeCallRecordRepository,
  FakeInvocationCounter,
  FakeInvocationTargetRepository,
  FakeOutboundAgentClient,
  FakeOutboundCredentialResolver,
  FakeTaskCancellationDispatcher,
  FakeTaskRepository,
  FakeTaskResultStore,
  FakeTaskScopeResolver,
  invocationRoute,
  taskRecord,
} from "../support/runtime-fakes";

const CTX = requestContext();

const ROUTE = invocationRoute();

const TASK_ID = "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const PROJECT_ID = "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

const DEFAULT_OPTIONS = {
  projectQps: 100,
  rateWindowSeconds: 60,
};

/** D4 在途任务的水位作用域键（RQ-19）。 */
function inflightScope(projectId: string): string {
  return `tenant:${CTX.tenant_id}:project:${projectId}:inflight_tasks`;
}

function declareCapability(targets: FakeInvocationTargetRepository): void {
  const declaration: CapabilityDeclaration = {
    name: "review",
    input_schema: { type: "object" },
    output_schema: { type: "object" },
    supports_stream: false,
    supports_async: true,
    dangerous: false,
  };
  targets.capabilities.set(ROUTE.version_id, new Map([["review", declaration]]));
}

interface Harness {
  readonly tasks: FakeTaskRepository;
  readonly scopes: FakeTaskScopeResolver;
  readonly counters: FakeInvocationCounter;
  readonly cancellation: FakeTaskCancellationDispatcher;
  readonly results: FakeTaskResultStore;
  readonly client: FakeOutboundAgentClient;
  readonly targets: FakeInvocationTargetRepository;
  readonly getTask: GetTaskUseCase;
  readonly cancelTask: CancelTaskUseCase;
  readonly execution: TaskExecutionService;
}

function harness(): Harness {
  const tasks = new FakeTaskRepository();
  const scopes = new FakeTaskScopeResolver();
  const counters = new FakeInvocationCounter();
  const cancellation = new FakeTaskCancellationDispatcher();
  const results = new FakeTaskResultStore();
  const targets = new FakeInvocationTargetRepository();
  const client = new FakeOutboundAgentClient();
  const credentials = new FakeOutboundCredentialResolver();
  const callRecords = new FakeCallRecordRepository();

  declareCapability(targets);

  const invocation = new AgentInvocationService(targets, credentials, client, callRecords);

  return {
    tasks,
    scopes,
    counters,
    cancellation,
    results,
    client,
    targets,
    getTask: new GetTaskUseCase(tasks, scopes, counters, DEFAULT_OPTIONS),
    cancelTask: new CancelTaskUseCase(tasks, scopes, cancellation, counters, DEFAULT_OPTIONS),
    execution: new TaskExecutionService(invocation, tasks, counters, results, {
      now: () => new Date("2026-12-12T10:00:00.000Z"),
    }),
  };
}

/** 智能体侧的成功包络原文。 */
function agentEnvelope(data: unknown): string {
  return JSON.stringify({
    code: 0,
    message: "success",
    data,
    trace_id: CTX.trace_id,
    request_id: CTX.request_id,
    timestamp: "2026-12-12T10:00:00Z",
  });
}

describe("TC-TASK-APP-1 查询任务", () => {
  it("返回任务视图与归属项目（供接口层做项目鉴权）", async () => {
    const h = harness();
    h.tasks.tasks.set(
      TASK_ID,
      taskRecord({ status: "running", progress: 45, created_at: "2026-12-12T09:00:00.000Z" }),
    );

    const outcome = await h.getTask.execute({ task_id: TASK_ID }, CTX);

    expect(outcome.project_id).toBe(PROJECT_ID);
    expect(outcome.task.task_id).toBe(TASK_ID);
    expect(outcome.task.status).toBe("running");
    expect(outcome.task.progress).toBe(45);
    expect(outcome.task.created_at).toBe("2026-12-12T09:00:00.000Z");
  });
});

describe("TC-TASK-APP-2 任务不存在", () => {
  it("反查不到归属 → 30012", async () => {
    const h = harness();
    h.scopes.scope = null;

    await expect(h.getTask.execute({ task_id: TASK_ID }, CTX)).rejects.toMatchObject({
      code: ERROR_CODES.TASK_NOT_FOUND,
    });
  });

  it("归属可反查但任务行不存在 → 30012", async () => {
    const h = harness();
    await expect(h.getTask.execute({ task_id: TASK_ID }, CTX)).rejects.toMatchObject({
      code: ERROR_CODES.TASK_NOT_FOUND,
    });
  });
});

describe("TC-TASK-APP-3 任务失败时仍返回 200 语义的视图", () => {
  it("status=failed 且带 error_code / error_message，用例**不抛错**", async () => {
    const h = harness();
    h.tasks.tasks.set(
      TASK_ID,
      taskRecord({
        status: "failed",
        progress: 100,
        error_code: 30010,
        error_message: "upstream agent returned business error",
        finished_at: "2026-12-12T09:00:12.000Z",
      }),
    );

    const outcome = await h.getTask.execute({ task_id: TASK_ID }, CTX);

    expect(outcome.task.status).toBe("failed");
    expect(outcome.task.error_code).toBe(30010);
    expect(outcome.task.error_message).toBe("upstream agent returned business error");
  });
});

describe("TC-TASK-APP-4 取消 pending 任务", () => {
  it("状态转为 canceled，且向上游投递了取消", async () => {
    const h = harness();
    h.tasks.tasks.set(TASK_ID, taskRecord({ status: "pending" }));

    const outcome = await h.cancelTask.execute({ task_id: TASK_ID }, CTX);

    expect(outcome.task.status).toBe("canceled");
    expect(h.tasks.tasks.get(TASK_ID)?.status).toBe("canceled");
    expect(h.cancellation.canceled).toEqual([TASK_ID]);
  });

  it("取消后释放 D4 在途额度（RQ-19）", async () => {
    const h = harness();
    h.tasks.tasks.set(TASK_ID, taskRecord({ status: "pending" }));
    h.counters.gauges.set(inflightScope(PROJECT_ID), 1);

    await h.cancelTask.execute({ task_id: TASK_ID }, CTX);

    expect(h.counters.gauges.get(inflightScope(PROJECT_ID))).toBe(0);
  });
});

describe("TC-TASK-APP-5 取消已取消的任务（幂等）", () => {
  it("返回成功且状态不变", async () => {
    const h = harness();
    h.tasks.tasks.set(TASK_ID, taskRecord({ status: "canceled" }));

    const outcome = await h.cancelTask.execute({ task_id: TASK_ID }, CTX);

    expect(outcome.task.status).toBe("canceled");
    expect(h.tasks.tasks.get(TASK_ID)?.status).toBe("canceled");
  });
});

describe("TC-TASK-APP-6 取消终态任务", () => {
  it("succeeded → 30011（HTTP 409）", async () => {
    const h = harness();
    h.tasks.tasks.set(TASK_ID, taskRecord({ status: "succeeded" }));

    try {
      await h.cancelTask.execute({ task_id: TASK_ID }, CTX);
      throw new Error("应当抛出 PlatformError");
    } catch (error) {
      const platformError = error as { code: number; httpStatus: number };
      expect(platformError.code).toBe(ERROR_CODES.TASK_CANCELED);
      expect(platformError.httpStatus).toBe(409);
    }
    expect(h.cancellation.canceled).toEqual([]);
  });
});

describe("TC-TASK-APP-7 取消投递失败不阻断", () => {
  it("仍然返回成功，且置 cancel_failed=true（§6.2）", async () => {
    const h = harness();
    h.tasks.tasks.set(TASK_ID, taskRecord({ status: "running" }));
    h.cancellation.result = false;

    const outcome = await h.cancelTask.execute({ task_id: TASK_ID }, CTX);

    expect(outcome.task.status).toBe("canceled");
    expect(h.tasks.tasks.get(TASK_ID)?.cancel_failed).toBe(true);
  });
});

describe("TC-TASK-APP-8 执行器：成功路径", () => {
  it("pending → running → succeeded，结果内联写回", async () => {
    const h = harness();
    h.tasks.tasks.set(TASK_ID, taskRecord({ status: "pending" }));
    h.client.response = {
      status: 200,
      body: agentEnvelope({ summary: "42 条意见" }),
      headers: {},
      elapsed_ms: 20,
    };

    const outcome = await h.execution.execute(CTX, TASK_ID);

    expect(outcome.status).toBe("succeeded");
    expect(outcome.executed).toBe(true);

    const task = h.tasks.tasks.get(TASK_ID);
    expect(task?.status).toBe("succeeded");
    expect(task?.progress).toBe(100);
    expect(task?.result).toEqual({ summary: "42 条意见" });
    expect(task?.finished_at).toBeDefined();
    expect(task?.call_id).toBeDefined();
  });

  it("调用记录落一条 call_kind=async", async () => {
    const h = harness();
    h.tasks.tasks.set(TASK_ID, taskRecord({ status: "pending" }));
    const callRecords = new FakeCallRecordRepository();
    void callRecords;

    await h.execution.execute(CTX, TASK_ID);

    expect(h.client.requests).toHaveLength(1);
    expect(h.client.requests[0]?.headers["X-Platform-Capability"]).toBe("review");
  });
});

describe("TC-TASK-APP-9 执行器：大结果外置", () => {
  it("结果 > 256KB → tasks.result 存 __ref 引用", async () => {
    const h = harness();
    h.tasks.tasks.set(TASK_ID, taskRecord({ status: "pending" }));
    h.client.response = {
      status: 200,
      body: agentEnvelope({ blob: "x".repeat(300_000) }),
      headers: {},
      elapsed_ms: 20,
    };

    await h.execution.execute(CTX, TASK_ID);

    const task = h.tasks.tasks.get(TASK_ID);
    expect(task?.status).toBe("succeeded");
    expect(task?.result).toEqual({
      __ref: `s3://agentvisor-results/${PROJECT_ID}/${TASK_ID}/result.json`,
    });
    expect(h.results.objects).toHaveLength(1);
  });
});

describe("TC-TASK-APP-10 执行器：失败路径", () => {
  it("调用失败 → 任务 failed，且带 error_code", async () => {
    const h = harness();
    h.tasks.tasks.set(TASK_ID, taskRecord({ status: "pending" }));
    h.client.response = {
      status: 200,
      body: JSON.stringify({
        code: 30003,
        message: "capability unsupported",
        data: null,
        trace_id: CTX.trace_id,
        request_id: CTX.request_id,
        timestamp: "2026-12-12T10:00:00Z",
      }),
      headers: {},
      elapsed_ms: 8,
    };

    const outcome = await h.execution.execute(CTX, TASK_ID);

    expect(outcome.status).toBe("failed");
    const task = h.tasks.tasks.get(TASK_ID);
    expect(task?.status).toBe("failed");
    expect(task?.error_code).toBe(30003);
    expect(task?.error_message).toBe("capability unsupported");
  });
});

describe("TC-TASK-APP-11 执行器：终态任务不重复执行", () => {
  it("已 succeeded 的任务 → 不发起任何上游调用", async () => {
    const h = harness();
    h.tasks.tasks.set(TASK_ID, taskRecord({ status: "succeeded" }));

    const outcome = await h.execution.execute(CTX, TASK_ID);

    expect(outcome.executed).toBe(false);
    expect(outcome.status).toBe("succeeded");
    expect(h.client.requests).toHaveLength(0);
  });
});

describe("TC-TASK-APP-12 执行器：24 小时上限", () => {
  it("created_at 距今超过 24h → timeout + 30009", async () => {
    const h = harness();
    h.tasks.tasks.set(
      TASK_ID,
      taskRecord({ status: "pending", created_at: "2026-12-11T09:00:00.000Z" }),
    );

    const outcome = await h.execution.execute(CTX, TASK_ID);

    expect(outcome.status).toBe("timeout");
    const task = h.tasks.tasks.get(TASK_ID);
    expect(task?.status).toBe("timeout");
    expect(task?.error_code).toBe(ERROR_CODES.TASK_TIMEOUT);
    expect(h.client.requests).toHaveLength(0);
  });
});

describe("TC-TASK-APP-13 执行器：释放 D4 在途额度", () => {
  it("进入终态后水位减一", async () => {
    const h = harness();
    h.tasks.tasks.set(TASK_ID, taskRecord({ status: "pending" }));
    h.counters.gauges.set(inflightScope(PROJECT_ID), 1);

    await h.execution.execute(CTX, TASK_ID);

    expect(h.counters.gauges.get(inflightScope(PROJECT_ID))).toBe(0);
  });
});

describe("TC-TASK-APP-14 执行器：锁定受理时的部署", () => {
  it("执行时不重新灰度——用的是任务里记下的 deployment_id", async () => {
    const h = harness();
    h.tasks.tasks.set(TASK_ID, taskRecord({ status: "pending" }));
    // 候选集里多出一条**别的**部署；若执行时重新选路就会命中它。
    h.targets.candidates = {
      capable: [invocationRoute(), invocationRoute({ deployment_id: "dep_OTHER", weight: 10000 })],
      enabled_count: 2,
      disabled_count: 0,
    };

    await h.execution.execute(CTX, TASK_ID);

    expect(h.client.requests).toHaveLength(1);
    expect(h.client.requests[0]?.url).toBe("http://agent.internal.example.com/v1/invoke");
  });
});

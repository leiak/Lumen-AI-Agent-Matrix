/**
 * 编排工作流（`schema_version = "1.0"`）的单元测试。
 *
 * 这个工作流是"编排"的**全部**平台侧语义：登记审批处理器 → 建镜像行 →
 * 交给执行模型跑图 → 回写节点态 → 落终态 → 返回结论。
 *
 * ## 为什么要 mock `@temporalio/workflow`
 *
 * workflow 代码跑在 Temporal 的**受限沙箱**里，普通 Node 进程里没有引擎上下文
 * （`workflowInfo()`、`setHandler()`、`proxyActivities()` 全都依赖引擎）。
 * 所以这里把整个模块换成**最小替身**：只保留工作流真正用到的那几个面，
 * 并记录调用顺序——顺序本身就是被测语义的一部分。
 *
 * ## 被测的三条"结论性"语义
 *
 *   1. 失败是**正常返回**，不是抛异常（引擎侧要分得清"跑完了但失败"与"崩了"）；
 *   2. 审批处理器**同步登记**（先到的批准不能找不到等待者）；
 *   3. 执行模型抛出的任何异常都被翻译成失败结论，绝不让 workflow 崩掉。
 */

import { ERROR_CODES, type OrchestrationWorkflowInput } from "@agentvisor/protocol";

/** 被 mock 的 `@temporalio/workflow` 的形状（只列工作流真正用到的面）。 */
interface TemporalMock {
  readonly __order: string[];
  readonly __activities: {
    beginExecution: jest.Mock;
    writeExecutionState: jest.Mock;
    finishExecution: jest.Mock;
    runAgentNode: jest.Mock;
    prepareSubflow: jest.Mock;
  };
  readonly setHandler: jest.Mock;
  readonly proxyActivities: jest.Mock;
}

jest.mock("@temporalio/workflow", () => {
  // 记录调用顺序：审批处理器必须在**第一个 await 之前**就位。
  const order: string[] = [];
  const activities = {
    beginExecution: jest.fn(async (): Promise<void> => {
      order.push("begin");
    }),
    writeExecutionState: jest.fn(async (): Promise<void> => {
      order.push("write");
    }),
    finishExecution: jest.fn(async (): Promise<void> => {
      order.push("finish");
    }),
    runAgentNode: jest.fn(async (): Promise<unknown> => {
      order.push("agent");
      return { status: "succeeded", output: { ok: true } };
    }),
    prepareSubflow: jest.fn(async (): Promise<unknown> => ({ found: false })),
  };
  return {
    __order: order,
    __activities: activities,
    defineSignal: jest.fn(() => "approval-signal"),
    setHandler: jest.fn(() => {
      order.push("handler");
    }),
    proxyActivities: jest.fn(() => activities),
    workflowInfo: jest.fn(() => ({ runId: "run-1" })),
    sleep: jest.fn(async (): Promise<void> => undefined),
    executeChild: jest.fn(async (): Promise<unknown> => ({ status: "completed" })),
    // `CancellationScope` 需要**真实的 workflow 上下文**——单元测试里给个最小替身。
    CancellationScope: class {
      run<T>(fn: () => T): T {
        return fn();
      }
      cancel(): void {
        /* 空操作：单元测试里没有需要取消的引擎定时器 */
      }
    },
  };
});

/** 取 mock 出来的 Temporal 面。 */
function temporal(): TemporalMock {
  return jest.requireMock<TemporalMock>("@temporalio/workflow");
}

/** 造一份工作流入参。 */
function workflowInput(): OrchestrationWorkflowInput {
  return {
    execution_id: "exec_1",
    tenant_id: "tenant-1",
    project_id: "project-1",
    environment_id: "env-1",
    orchestration_id: "orc_1",
    trace_id: "trace-1",
    inputs: { order_id: "A-1" },
    dsl: {
      schema_version: "1.0",
      name: "demo",
      nodes: [
        {
          id: "worker",
          type: "agent",
          agent: { agent_name: "demo", capability: "run" },
        },
        { id: "done", type: "end" },
      ],
      edges: [{ from: "worker", to: "done" }],
    },
  };
}

describe("编排工作流 · v1", () => {
  beforeEach(() => {
    const mock = temporal();
    mock.__order.length = 0;
    mock.__activities.beginExecution.mockClear();
    mock.__activities.writeExecutionState.mockClear();
    mock.__activities.finishExecution.mockClear();
    mock.__activities.runAgentNode.mockClear();
    mock.setHandler.mockClear();
    mock.proxyActivities.mockClear();
  });

  it("TC-ORC-EXEC-96：正常跑完 → 返回 `completed`，并把执行态回写到镜像", async () => {
    const { orchestrationV1Workflow } = await import("../src/workflow/orchestration-v1.workflow");
    const mock = temporal();

    const result = await orchestrationV1Workflow(workflowInput());

    expect(result.status).toBe("completed");
    expect(result.outputs).toEqual({});
    // 镜像三件套：建行 → 回写节点态 → 落终态。
    expect(mock.__activities.beginExecution).toHaveBeenCalledTimes(1);
    expect(mock.__activities.writeExecutionState).toHaveBeenCalled();
    expect(mock.__activities.finishExecution).toHaveBeenCalledTimes(1);
    const finished = mock.__activities.finishExecution.mock.calls[0]?.[0] as {
      status: string;
      node_states: readonly { node_id: string; status: string }[];
    };
    expect(finished.status).toBe("completed");
    expect(finished.node_states.map((state) => state.node_id)).toEqual(["worker", "done"]);
  });

  it("TC-ORC-EXEC-97：建行时带上作用域、Temporal 运行 id 与入口参数", async () => {
    const { orchestrationV1Workflow } = await import("../src/workflow/orchestration-v1.workflow");
    const mock = temporal();

    await orchestrationV1Workflow(workflowInput());

    const begun = mock.__activities.beginExecution.mock.calls[0]?.[0] as {
      tenant_id: string;
      temporal_run_id: string;
      inputs: Record<string, unknown>;
      started_at: string;
    };
    expect(begun.tenant_id).toBe("tenant-1");
    expect(begun.temporal_run_id).toBe("run-1");
    expect(begun.inputs).toEqual({ order_id: "A-1" });
    expect(begun.started_at).toEqual(expect.any(String));
  });

  it("TC-ORC-EXEC-98：节点失败 → 工作流**正常返回**失败结论（不是抛异常）", async () => {
    const { orchestrationV1Workflow } = await import("../src/workflow/orchestration-v1.workflow");
    const mock = temporal();
    mock.__activities.runAgentNode.mockImplementation(async (): Promise<unknown> => ({
      status: "failed",
      error_code: ERROR_CODES.AGENT_OFFLINE,
      error_message: "智能体离线",
    }));

    const result = await orchestrationV1Workflow(workflowInput());

    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(ERROR_CODES.AGENT_OFFLINE);
    expect(result.error_message).toBe("智能体离线");
    // 终态照样落镜像——执行态镜像是结果的唯一真源。
    expect(mock.__activities.finishExecution).toHaveBeenCalledTimes(1);
  });

  it("TC-ORC-EXEC-99：审批处理器在**第一个 await 之前**就登记好", async () => {
    const { orchestrationV1Workflow } = await import("../src/workflow/orchestration-v1.workflow");
    const mock = temporal();

    await orchestrationV1Workflow(workflowInput());

    const handlerIndex = mock.__order.indexOf("handler");
    const beginIndex = mock.__order.indexOf("begin");
    expect(handlerIndex).toBeGreaterThanOrEqual(0);
    expect(handlerIndex).toBeLessThan(beginIndex);
  });

  it("TC-ORC-EXEC-100：能力调用 Activity 的**引擎级重试是关掉的**", async () => {
    const { orchestrationV1Workflow } = await import("../src/workflow/orchestration-v1.workflow");
    const mock = temporal();

    await orchestrationV1Workflow(workflowInput());

    const agentOptions = mock.proxyActivities.mock.calls[0]?.[0] as {
      retry: { maximumAttempts: number };
    };
    expect(agentOptions.retry.maximumAttempts).toBe(1);
  });

  it("TC-ORC-EXEC-101：回写节点态时带上作用域与全部节点态", async () => {
    const { orchestrationV1Workflow } = await import("../src/workflow/orchestration-v1.workflow");
    const mock = temporal();

    await orchestrationV1Workflow(workflowInput());

    const written = mock.__activities.writeExecutionState.mock.calls[0]?.[0] as {
      execution_id: string;
      node_states: readonly { node_id: string; status: string }[];
    };
    expect(written.execution_id).toBe("exec_1");
    expect(written.node_states.map((state) => state.node_id)).toEqual(["worker", "done"]);
  });

  it("TC-ORC-EXEC-102：回写镜像时炸了 → 工作流把它翻译成失败结论（不崩）", async () => {
    const { orchestrationV1Workflow } = await import("../src/workflow/orchestration-v1.workflow");
    const mock = temporal();
    mock.__activities.writeExecutionState.mockImplementation(async (): Promise<void> => {
      throw new Error("镜像表写不进去");
    });

    const result = await orchestrationV1Workflow(workflowInput());

    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(ERROR_CODES.INTERNAL_ERROR);
    expect(result.error_message).toBe("镜像表写不进去");
  });

  it("TC-ORC-EXEC-103：登记好的审批信号处理器把批准送进登记簿（先到的批准不丢）", async () => {
    const { orchestrationV1Workflow } = await import("../src/workflow/orchestration-v1.workflow");
    const mock = temporal();
    await orchestrationV1Workflow(workflowInput());

    const handler = mock.setHandler.mock.calls[0]?.[1] as (payload: {
      node_id: string;
      approved: boolean;
    }) => void;

    expect(() => {
      handler({ node_id: "approval-1", approved: true });
    }).not.toThrow();
  });
});

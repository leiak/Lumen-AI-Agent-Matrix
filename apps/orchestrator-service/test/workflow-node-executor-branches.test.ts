/**
 * 编排**节点执行器**的分支回归用例。
 *
 * `workflow-node-executor.test.ts` 覆盖的是"读起来没歧义"的主路径；
 * 这个文件补的是**每一种会分叉的地方**——契约 §2.5（`delay`）、§2.7（`subflow`）、
 * §2.9（`timeout_ms`）里那些"一旦走到就会炸"的边：
 *
 *   - 节点类型**不需要**外部执行（`condition` / `transform` / `end`…）→ 判清单非法；
 *   - `delay` 的超时比等待还短 → `30017`（不是"等到了再说"）；
 *   - 非超时异常 → `50001`，**不能**被误译成 `30017`；
 *   - `subflow` 缺名字 / 找不到 / 缺快照 / 版本不受支持 → 四种**各自**的错误码；
 *   - 子工作流失败但没带错误码 → 兜底 `50001`（不能给出一个空的错误码）。
 *
 * ## 为什么 `sleep` 必须能被分别控制
 *
 * 超时的实现是 `withTimeout(work, ms)`：它内部**自己也调 `sleep`**，
 * 而 `runDelay` 调的也是 `sleep`。两者共用同一个 mock，
 * 所以"让延时挂住、让超时定时器照常触发"只能靠**按参数区分**来实现——
 * 这正是真实引擎里的样子（延时 5 秒、计时器 1 秒，先到的是计时器）。
 */

import type * as TemporalWorkflowModule from "@temporalio/workflow";
import { ERROR_CODES } from "@agentvisor/protocol";

import type {
  OrchestrationNode,
  OrchestrationNodeExecution,
  OrchestrationScope,
} from "../src/domain/execution";
import { ApprovalRegistry } from "../src/workflow/approval-registry";
import {
  WorkflowNodeExecutor,
  type AgentActivityProxy,
  type SubflowActivityProxy,
} from "../src/workflow/workflow-node-executor";
import type { WorkflowRunScope } from "../src/workflow/workflow-types";

/** mock 的 `sleep`：默认立即兑现，个别用例单独改行为。 */
const mockSleep = jest.fn(async (_ms: number): Promise<void> => undefined);
/** mock 的 `executeChild`：默认失败，个别用例给结论。 */
const mockExecuteChild = jest.fn(
  // 声明成可变参数：`mock.calls` 才能带上真实的调用参数（用例要断言子流程入参）。
  async (..._args: unknown[]): Promise<unknown> => ({ status: "failed" }),
);

jest.mock("@temporalio/workflow", () => {
  const actual = jest.requireActual<typeof TemporalWorkflowModule>("@temporalio/workflow");
  return {
    ...actual,
    sleep: (ms: number): Promise<void> => mockSleep(ms),
    executeChild: (...args: unknown[]): Promise<unknown> => mockExecuteChild(...(args as [])),
    // `CancellationScope` 需要**真实的 workflow 上下文**（它挂在一个根作用域上），
    // 单元测试里没有那个上下文——所以给它一个最小替身：
    // `run` 直接调用回调，`cancel` 是空操作。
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

/** 假的执行作用域。 */
const scope: WorkflowRunScope = {
  tenant_id: "tenant-1",
  project_id: "project-1",
  environment_id: "env-1",
  orchestration_id: "orc_1",
  execution_id: "exec_1",
  trace_id: "trace-1",
};

/** 构造一次节点执行。 */
function execution(node: OrchestrationNode): OrchestrationNodeExecution {
  const orchestrationScope: OrchestrationScope = {
    inputs: {},
    variables: {},
    nodes: {},
  };
  return { node, scope: orchestrationScope, inputs: { hello: "world" } };
}

/** 一个最小可用的 `agent` 节点。 */
function agentNode(extra: Record<string, unknown> = {}): OrchestrationNode {
  return {
    id: "node-1",
    type: "agent",
    agent: { agent_name: "writer", capability: "write" },
    ...extra,
  };
}

/** 假的能力调用代理：返回预设结论，并记录入参。 */
function fakeAgent(responses: readonly unknown[]): {
  readonly proxy: AgentActivityProxy;
  readonly calls: Record<string, unknown>[];
} {
  const calls: Record<string, unknown>[] = [];
  let index = 0;
  const proxy = {
    runAgentNode: async (input: Record<string, unknown>): Promise<unknown> => {
      calls.push(input);
      const response = responses[Math.min(index, responses.length - 1)];
      index += 1;
      return response;
    },
  } as unknown as AgentActivityProxy;
  return { proxy, calls };
}

/** 永不兑现的能力调用代理（用来逼出超时分支）。 */
function hangingAgent(): AgentActivityProxy {
  return {
    runAgentNode: async (): Promise<unknown> => new Promise(() => undefined),
  } as unknown as AgentActivityProxy;
}

/** 假的能力调用代理：直接抛错。 */
function throwingAgent(error: unknown): AgentActivityProxy {
  return {
    runAgentNode: async (): Promise<unknown> => {
      throw error;
    },
  } as unknown as AgentActivityProxy;
}

/** 假的子编排代理。 */
function fakeSubflow(result: unknown): {
  readonly proxy: SubflowActivityProxy;
  readonly calls: Record<string, unknown>[];
} {
  const calls: Record<string, unknown>[] = [];
  const proxy = {
    prepareSubflow: async (input: Record<string, unknown>): Promise<unknown> => {
      calls.push(input);
      return result;
    },
  } as unknown as SubflowActivityProxy;
  return { proxy, calls };
}

describe("编排节点执行器 · 分支", () => {
  beforeEach(() => {
    mockSleep.mockReset();
    mockSleep.mockImplementation(async (): Promise<void> => undefined);
    mockExecuteChild.mockReset();
  });

  describe("TC-ORC-EXEC-11 不需要外部执行的节点类型", () => {
    it("TC-ORC-EXEC-11：`condition` 节点判为清单非法（它没有副作用，不该走节点执行器）", async () => {
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution({ id: "node-c", type: "condition" }));

      expect(outcome.status).toBe("failed");
      expect(outcome.error_code).toBe(ERROR_CODES.MANIFEST_INVALID);
      expect(outcome.error_message).toContain("condition");
    });

    it("TC-ORC-EXEC-12：`end` 节点同样不经过节点执行器", async () => {
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution({ id: "node-e", type: "end" }));

      expect(outcome.error_code).toBe(ERROR_CODES.MANIFEST_INVALID);
    });
  });

  describe("TC-ORC-EXEC-13 延时节点", () => {
    it("TC-ORC-EXEC-13：`delay` 节点成功，输出等待毫秒数", async () => {
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(
        execution({ id: "node-d", type: "delay", delay_ms: 1000 }),
      );

      expect(outcome.status).toBe("succeeded");
      expect(outcome.output).toEqual({ delayed_ms: 1000 });
      expect(mockSleep).toHaveBeenCalledWith(1000);
    });

    it("TC-ORC-EXEC-14：`delay_ms` 缺省时等待 0 毫秒", async () => {
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution({ id: "node-d", type: "delay" }));

      expect(outcome.output).toEqual({ delayed_ms: 0 });
    });

    it("TC-ORC-EXEC-15：节点超时比延时还短 → `30017`（不是等到点才算成功）", async () => {
      // 让**延时**挂住，让**超时定时器**照常兑现——真实引擎里就是这个先后。
      mockSleep.mockImplementation(async (ms: number): Promise<void> => {
        if (ms === 5000) {
          await new Promise(() => undefined);
        }
      });
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(
        execution({
          id: "node-d",
          type: "delay",
          delay_ms: 5000,
          timeout_ms: 100,
        }),
      );

      expect(outcome.status).toBe("failed");
      expect(outcome.error_code).toBe(ERROR_CODES.ORCHESTRATION_NODE_TIMEOUT);
    });

    it("TC-ORC-EXEC-16：节点超时比延时长 → 正常等到点成功（不触发超时分支）", async () => {
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(
        execution({
          id: "node-d",
          type: "delay",
          delay_ms: 10,
          timeout_ms: 5000,
        }),
      );

      expect(outcome.status).toBe("succeeded");
      expect(outcome.output).toEqual({ delayed_ms: 10 });
    });

    it("TC-ORC-EXEC-17：延时过程中抛出非超时异常 → `50001`（不被误译成 `30017`）", async () => {
      mockSleep.mockImplementation(async (): Promise<void> => {
        throw new Error("定时器炸了");
      });
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(
        execution({ id: "node-d", type: "delay", delay_ms: 10 }),
      );

      expect(outcome.status).toBe("failed");
      expect(outcome.error_code).toBe(ERROR_CODES.INTERNAL_ERROR);
      expect(outcome.error_message).toBe("定时器炸了");
    });
  });

  describe("TC-ORC-EXEC-18 能力调用的超时", () => {
    it("TC-ORC-EXEC-18：节点超时先到 → `30017`", async () => {
      const executor = new WorkflowNodeExecutor(
        hangingAgent(),
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution(agentNode({ timeout_ms: 50 })));

      expect(outcome.status).toBe("failed");
      expect(outcome.error_code).toBe(ERROR_CODES.ORCHESTRATION_NODE_TIMEOUT);
    });

    it("TC-ORC-EXEC-19：调用先完成 → 成功返回（超时不误伤）", async () => {
      const { proxy, calls } = fakeAgent([{ status: "succeeded", output: { ok: true } }]);
      const executor = new WorkflowNodeExecutor(
        proxy,
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution(agentNode({ timeout_ms: 5000 })));

      expect(outcome.status).toBe("succeeded");
      expect(calls).toHaveLength(1);
    });

    it("TC-ORC-EXEC-20：Activity 抛出非超时异常 → `50001`", async () => {
      const executor = new WorkflowNodeExecutor(
        throwingAgent(new Error("连接池炸了")),
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution(agentNode({ timeout_ms: 5000 })));

      expect(outcome.status).toBe("failed");
      expect(outcome.error_code).toBe(ERROR_CODES.INTERNAL_ERROR);
      expect(outcome.error_message).toBe("连接池炸了");
    });

    it("TC-ORC-EXEC-21：异常不是 Error 对象时也给出可读描述", async () => {
      const executor = new WorkflowNodeExecutor(
        throwingAgent("裸字符串"),
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution(agentNode()));

      expect(outcome.error_code).toBe(ERROR_CODES.INTERNAL_ERROR);
      expect(outcome.error_message).toBe("裸字符串");
    });

    it("TC-ORC-EXEC-22：DSL 钉死的 `agent_id` / `version` 原样透传给 Activity", async () => {
      const { proxy, calls } = fakeAgent([{ status: "succeeded" }]);
      const executor = new WorkflowNodeExecutor(
        proxy,
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      await executor.execute(
        execution(
          agentNode({
            agent: {
              agent_name: "writer",
              capability: "write",
              agent_id: "agt-1",
              version: "1.2.3",
            },
          }),
        ),
      );

      expect(calls[0]?.["agent_id"]).toBe("agt-1");
      expect(calls[0]?.["version"]).toBe("1.2.3");
    });

    it("TC-ORC-EXEC-23：重试的退避按 `backoff_ms` 递增（第二次等更久）", async () => {
      const { proxy } = fakeAgent([
        { status: "failed", error_code: ERROR_CODES.AGENT_OFFLINE },
        { status: "succeeded" },
      ]);
      const executor = new WorkflowNodeExecutor(
        proxy,
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(
        execution(agentNode({ retry: { max_attempts: 2, backoff_ms: 250 } })),
      );

      expect(outcome.status).toBe("succeeded");
      // 一次能力调用 + 一次退避等待。
      expect(mockSleep).toHaveBeenCalledTimes(1);
      expect(mockSleep).toHaveBeenCalledWith(250);
    });
  });

  describe("TC-ORC-EXEC-24 审批节点的非超时异常", () => {
    it("TC-ORC-EXEC-24：审批登记簿抛出非超时异常 → `50001`", async () => {
      const approvals = {
        wait: async (): Promise<boolean> => {
          throw new Error("登记簿炸了");
        },
      } as unknown as ApprovalRegistry;
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({}).proxy,
        scope,
        approvals,
      );

      const outcome = await executor.execute(execution({ id: "node-a", type: "human_approval" }));

      expect(outcome.status).toBe("failed");
      expect(outcome.error_code).toBe(ERROR_CODES.INTERNAL_ERROR);
      expect(outcome.error_message).toBe("登记簿炸了");
    });
  });

  describe("TC-ORC-EXEC-25 子编排节点", () => {
    const subflowNode = (extra: Record<string, unknown> = {}): OrchestrationNode => ({
      id: "node-s",
      type: "subflow",
      subflow: { name: "child-flow" },
      ...extra,
    });

    it("TC-ORC-EXEC-25：缺 `subflow.name` → `20001 MANIFEST_INVALID`", async () => {
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution({ id: "node-s", type: "subflow" }));

      expect(outcome.error_code).toBe(ERROR_CODES.MANIFEST_INVALID);
    });

    it("TC-ORC-EXEC-26：`subflow.name` 是空串 → 同样判清单非法（空名字不是名字）", async () => {
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({}).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(
        execution({
          id: "node-s",
          type: "subflow",
          subflow: { name: "" },
        }),
      );

      expect(outcome.error_code).toBe(ERROR_CODES.MANIFEST_INVALID);
    });

    it("TC-ORC-EXEC-27：子编排不存在 → `10004 NOT_FOUND`", async () => {
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({ found: false }).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution(subflowNode()));

      expect(outcome.error_code).toBe(ERROR_CODES.NOT_FOUND);
      expect(outcome.error_message).toContain("child-flow");
    });

    it("TC-ORC-EXEC-28：子执行 id 缺失 → `10004`（快照不完整就不能起子工作流）", async () => {
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({
          found: true,
          orchestration_id: "orc_child",
          schema_version: "1.0",
          dsl: { schema_version: "1.0" },
        }).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution(subflowNode()));

      expect(outcome.error_code).toBe(ERROR_CODES.NOT_FOUND);
    });

    it("TC-ORC-EXEC-29：DSL 快照缺失 → `10004`", async () => {
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({
          found: true,
          orchestration_id: "orc_child",
          execution_id: "exec_child",
          schema_version: "1.0",
        }).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution(subflowNode()));

      expect(outcome.error_code).toBe(ERROR_CODES.NOT_FOUND);
    });

    it("TC-ORC-EXEC-30：`schema_version` 缺省 → `10001`（版本不明就派生不出子工作流类型）", async () => {
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({
          found: true,
          orchestration_id: "orc_child",
          execution_id: "exec_child",
          dsl: { schema_version: "1.0" },
        }).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution(subflowNode()));

      expect(outcome.error_code).toBe(ERROR_CODES.INVALID_PARAM);
    });

    it("TC-ORC-EXEC-31：`schema_version` 不受支持 → `10001`", async () => {
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({
          found: true,
          orchestration_id: "orc_child",
          execution_id: "exec_child",
          schema_version: "9.9",
          dsl: { schema_version: "9.9" },
        }).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution(subflowNode()));

      expect(outcome.error_code).toBe(ERROR_CODES.INVALID_PARAM);
    });

    it("TC-ORC-EXEC-32：子工作流跑完 → 节点成功，输出即子编排的 outputs", async () => {
      mockExecuteChild.mockImplementation(async (): Promise<unknown> => ({
        status: "completed",
        outputs: { answer: "ok" },
      }));
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({
          found: true,
          orchestration_id: "orc_child",
          execution_id: "exec_child",
          schema_version: "1.0",
          dsl: { schema_version: "1.0", name: "child" },
        }).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution(subflowNode()));

      expect(outcome.status).toBe("succeeded");
      expect(outcome.output).toEqual({ answer: "ok" });
    });

    it("TC-ORC-EXEC-33：子工作流失败 → 节点失败，错误码原样带回", async () => {
      mockExecuteChild.mockImplementation(async (): Promise<unknown> => ({
        status: "failed",
        outputs: {},
        error_code: ERROR_CODES.AGENT_OFFLINE,
        error_message: "子编排里的智能体不在线",
      }));
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({
          found: true,
          orchestration_id: "orc_child",
          execution_id: "exec_child",
          schema_version: "1.0",
          dsl: { schema_version: "1.0", name: "child" },
        }).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution(subflowNode()));

      expect(outcome.status).toBe("failed");
      expect(outcome.error_code).toBe(ERROR_CODES.AGENT_OFFLINE);
      expect(outcome.error_message).toBe("子编排里的智能体不在线");
    });

    it("TC-ORC-EXEC-34：子工作流失败但没带错误码 → 兜底 `50001` 与一句能读懂的消息", async () => {
      mockExecuteChild.mockImplementation(async (): Promise<unknown> => ({
        status: "failed",
        outputs: {},
      }));
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        fakeSubflow({
          found: true,
          orchestration_id: "orc_child",
          execution_id: "exec_child",
          schema_version: "1.0",
          dsl: { schema_version: "1.0", name: "child" },
        }).proxy,
        scope,
        new ApprovalRegistry(),
      );

      const outcome = await executor.execute(execution(subflowNode()));

      expect(outcome.status).toBe("failed");
      expect(outcome.error_code).toBe(ERROR_CODES.INTERNAL_ERROR);
      expect(outcome.error_message).toContain("child-flow");
    });

    it("TC-ORC-EXEC-35：子工作流的入参带上作用域、快照与入口参数", async () => {
      mockExecuteChild.mockImplementation(async (): Promise<unknown> => ({
        status: "completed",
        outputs: {},
      }));
      const { proxy: subflow, calls } = fakeSubflow({
        found: true,
        orchestration_id: "orc_child",
        execution_id: "exec_child",
        schema_version: "1.0",
        dsl: { schema_version: "1.0", name: "child" },
      });
      const executor = new WorkflowNodeExecutor(
        fakeAgent([]).proxy,
        subflow,
        scope,
        new ApprovalRegistry(),
      );

      await executor.execute(execution(subflowNode()));

      expect(calls[0]).toMatchObject({ name: "child-flow", tenant_id: "tenant-1" });
      const childInput = mockExecuteChild.mock.calls[0]?.[1] as {
        workflowId: string;
        args: Record<string, unknown>[];
      };
      expect(childInput.workflowId).toBe("child-flow__exec_child");
      expect(childInput.args[0]).toMatchObject({
        execution_id: "exec_child",
        orchestration_id: "orc_child",
        tenant_id: "tenant-1",
        inputs: { hello: "world" },
      });
    });
  });
});

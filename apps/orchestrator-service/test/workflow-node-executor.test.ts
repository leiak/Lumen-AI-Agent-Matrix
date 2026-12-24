/**
 * 编排**节点执行器**（workflow 侧）的单元测试。
 *
 * 覆盖的是编排契约 §2.1（`agent` 节点）、§2.4（`human_approval`）、
 * §2.9（节点级 `retry`）里那些"读起来没歧义、跑起来容易分叉"的语义：
 *
 *   - `allow_dangerous` 必须**原样**传给 Activity（闸门在那一侧）；
 *   - 重试按**错误码**判定（不是按"抛没抛异常"）；
 *   - 审批被拒**不是**失败（路由交给下游 `condition`）。
 *
 * ## 为什么 `sleep` 被 mock 掉
 *
 * 节点重试的退避要睡一会儿，而 `sleep` 是 **Temporal 的 API**——
 * 它只在工作流上下文里有意义。单元测试里我们只关心"睡几次、隔多久"，
 * 不关心引擎的定时器，所以把它换成**立即 resolve** 的假实现。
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

jest.mock("@temporalio/workflow", () => {
  const actual = jest.requireActual<typeof TemporalWorkflowModule>("@temporalio/workflow");
  return {
    ...actual,
    sleep: jest.fn(async (): Promise<void> => undefined),
    // `CancellationScope` 需要**真实的 workflow 上下文**（它挂在一个根作用域上），
    // 单元测试里没有那个上下文——所以给它一个最小替身：
    // `run` 直接调用回调，`cancel` 是空操作。
    // 这里替掉的是**引擎机制**，不是**平台语义**：超时该翻译成什么错误码，
    // 仍由 `workflow-support.ts` 的 `withTimeout` 与节点执行器决定。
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

/** 假的能力调用 Activity：按顺序返回预设结论，并记录入参。 */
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

/** 从不被调用的子编排代理。 */
const unusedSubflow = {} as SubflowActivityProxy;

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

describe("编排节点执行器", () => {
  it("TC-ORC-EXEC-9：`agent` 节点缺 agent 定义时判为清单非法", async () => {
    const { proxy, calls } = fakeAgent([{ status: "succeeded" }]);
    const executor = new WorkflowNodeExecutor(proxy, unusedSubflow, scope, new ApprovalRegistry());
    const outcome = await executor.execute(execution({ id: "node-1", type: "agent" }));
    expect(outcome.status).toBe("failed");
    expect(outcome.error_code).toBe(ERROR_CODES.MANIFEST_INVALID);
    expect(calls).toHaveLength(0);
  });

  it("TC-ORC-DANGER-2：`allow_dangerous` 缺省时传 false", async () => {
    const { proxy, calls } = fakeAgent([{ status: "succeeded", output: { ok: true } }]);
    const executor = new WorkflowNodeExecutor(proxy, unusedSubflow, scope, new ApprovalRegistry());
    await executor.execute(execution(agentNode()));
    expect(calls[0]?.["allow_dangerous"]).toBe(false);
  });

  it("TC-ORC-DANGER-3：`allow_dangerous: true` 时原样传下去（闸门在 Activity 那一侧）", async () => {
    const { proxy, calls } = fakeAgent([{ status: "succeeded", output: { ok: true } }]);
    const executor = new WorkflowNodeExecutor(proxy, unusedSubflow, scope, new ApprovalRegistry());
    await executor.execute(execution(agentNode({ allow_dangerous: true })));
    expect(calls[0]?.["allow_dangerous"]).toBe(true);
  });

  it("TC-ORC-EXEC-10：节点作用域原样带给 Activity", async () => {
    const { proxy, calls } = fakeAgent([{ status: "succeeded" }]);
    const executor = new WorkflowNodeExecutor(proxy, unusedSubflow, scope, new ApprovalRegistry());
    await executor.execute(execution(agentNode()));
    expect(calls[0]?.["tenant_id"]).toBe("tenant-1");
    expect(calls[0]?.["environment_id"]).toBe("env-1");
    expect(calls[0]?.["execution_id"]).toBe("exec_1");
    expect(calls[0]?.["node_id"]).toBe("node-1");
    expect(calls[0]?.["input"]).toEqual({ hello: "world" });
  });

  it("TC-ORC-RETRY-1：失败且错误码可重试时，按 max_attempts 重试", async () => {
    const { proxy, calls } = fakeAgent([
      { status: "failed", error_code: ERROR_CODES.AGENT_OFFLINE },
      { status: "failed", error_code: ERROR_CODES.AGENT_OFFLINE },
      { status: "succeeded", output: { ok: true } },
    ]);
    const executor = new WorkflowNodeExecutor(proxy, unusedSubflow, scope, new ApprovalRegistry());
    const outcome = await executor.execute(execution(agentNode({ retry: { max_attempts: 3 } })));
    expect(outcome.status).toBe("succeeded");
    expect(calls).toHaveLength(3);
  });

  it("TC-ORC-RETRY-2：错误码不可重试时，不重试", async () => {
    const { proxy, calls } = fakeAgent([
      { status: "failed", error_code: ERROR_CODES.DANGEROUS_CAPABILITY_FORBIDDEN },
    ]);
    const executor = new WorkflowNodeExecutor(proxy, unusedSubflow, scope, new ApprovalRegistry());
    const outcome = await executor.execute(execution(agentNode({ retry: { max_attempts: 3 } })));
    expect(outcome.status).toBe("failed");
    expect(outcome.error_code).toBe(ERROR_CODES.DANGEROUS_CAPABILITY_FORBIDDEN);
    expect(calls).toHaveLength(1);
  });

  it("TC-ORC-RETRY-3：retry_on 白名单命中时重试（哪怕该码在真源里不可重试）", async () => {
    const { proxy, calls } = fakeAgent([
      { status: "failed", error_code: ERROR_CODES.DANGEROUS_CAPABILITY_FORBIDDEN },
      { status: "succeeded" },
    ]);
    const executor = new WorkflowNodeExecutor(proxy, unusedSubflow, scope, new ApprovalRegistry());
    const outcome = await executor.execute(
      execution(
        agentNode({
          retry: {
            max_attempts: 2,
            retry_on: [ERROR_CODES.DANGEROUS_CAPABILITY_FORBIDDEN],
          },
        }),
      ),
    );
    expect(outcome.status).toBe("succeeded");
    expect(calls).toHaveLength(2);
  });

  it("TC-ORC-RETRY-4：max_attempts 缺省为 1（不重试）", async () => {
    const { proxy, calls } = fakeAgent([
      { status: "failed", error_code: ERROR_CODES.AGENT_OFFLINE },
    ]);
    const executor = new WorkflowNodeExecutor(proxy, unusedSubflow, scope, new ApprovalRegistry());
    const outcome = await executor.execute(execution(agentNode()));
    expect(outcome.status).toBe("failed");
    expect(calls).toHaveLength(1);
  });

  it("TC-ORC-APPROVAL-1：审批通过时节点成功，输出 approved=true", async () => {
    const approvals = new ApprovalRegistry();
    const executor = new WorkflowNodeExecutor(
      fakeAgent([{ status: "succeeded" }]).proxy,
      unusedSubflow,
      scope,
      approvals,
    );
    const node = {
      id: "node-approve",
      type: "human_approval",
      assignee: "u1",
    } as OrchestrationNode;
    const waiting = executor.execute(execution(node));
    approvals.deliver({ node_id: "node-approve", approved: true });
    const outcome = await waiting;
    expect(outcome.status).toBe("succeeded");
    expect(outcome.output).toEqual({ approved: true });
  });

  it("TC-ORC-APPROVAL-2：审批被拒时节点**仍算成功**（路由交给下游 condition）", async () => {
    const approvals = new ApprovalRegistry();
    const executor = new WorkflowNodeExecutor(
      fakeAgent([{ status: "succeeded" }]).proxy,
      unusedSubflow,
      scope,
      approvals,
    );
    const node = {
      id: "node-approve",
      type: "human_approval",
      assignee: "u1",
    } as OrchestrationNode;
    const waiting = executor.execute(execution(node));
    approvals.deliver({ node_id: "node-approve", approved: false });
    const outcome = await waiting;
    expect(outcome.status).toBe("succeeded");
    expect(outcome.output).toEqual({ approved: false });
  });

  it("TC-ORC-APPROVAL-3：审批等待超时 → 节点**失败**（30017），不是默认批准", async () => {
    const approvals = new ApprovalRegistry();
    const executor = new WorkflowNodeExecutor(
      fakeAgent([{ status: "succeeded" }]).proxy,
      unusedSubflow,
      scope,
      approvals,
    );
    const node = {
      id: "node-approve",
      type: "human_approval",
      assignee: "u1",
      approval_timeout_ms: 1,
    } as OrchestrationNode;
    // 没人投递审批结论：`sleep` 被 mock 成立即 resolve，所以超时立刻到达。
    const outcome = await executor.execute(execution(node));
    expect(outcome.status).toBe("failed");
    expect(outcome.error_code).toBe(ERROR_CODES.ORCHESTRATION_NODE_TIMEOUT);
  });
});

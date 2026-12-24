/**
 * 编排**执行模型**的单元测试。
 *
 * 覆盖的是编排契约 §2 / §3 / §4 里那些"读起来没歧义、跑起来容易分叉"的语义：
 * 条件分支、边的条件、并行归属、失败补偿、没走到 `end` 的死路。
 *
 * 这里的求值器与节点执行器都是**假的**——本文件只测编排语义，
 * 不测表达式方言（那是 `src/domain/expressions/` 的事）。
 */

import {
  isTruthy,
  runOrchestration,
  type OrchestrationDocument,
  type OrchestrationEvaluator,
  type OrchestrationNodeExecutor,
  type OrchestrationNodeOutcome,
  type OrchestrationScope,
} from "../src/domain/execution";

/** 按 `a.b.c` 取值。 */
function resolvePath(path: string, scope: OrchestrationScope): unknown {
  const parts = path.split(".").filter((part) => part.length > 0);
  let current: unknown = scope;
  for (const part of parts) {
    if (current === null || typeof current !== "object") {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/** 假求值器：只认字面量、`{{ }}` 包裹与点路径。 */
function fakeEvaluator(): OrchestrationEvaluator {
  const strip = (text: string): string => {
    const trimmed = text.trim();
    if (trimmed.startsWith("{{") && trimmed.endsWith("}}")) {
      return trimmed.slice(2, -2).trim();
    }
    return trimmed;
  };
  return {
    async evaluate(expression: string, scope: OrchestrationScope): Promise<unknown> {
      const inner = strip(expression);
      if (inner === "true") {
        return true;
      }
      if (inner === "false") {
        return false;
      }
      return resolvePath(inner, scope);
    },
    async render(text: string, scope: OrchestrationScope): Promise<unknown> {
      const inner = strip(text);
      if (inner !== text.trim()) {
        return resolvePath(inner, scope);
      }
      return text;
    },
    async applyTransform(): Promise<unknown> {
      return undefined;
    },
  };
}

/** 假节点执行器：按节点 id 给出预设结果，并记录执行顺序。 */
function fakeExecutor(
  outcomes: Record<string, OrchestrationNodeOutcome> = {},
): OrchestrationNodeExecutor & { readonly executed: string[] } {
  const executed: string[] = [];
  return {
    executed,
    async execute(execution): Promise<OrchestrationNodeOutcome> {
      executed.push(execution.node.id);
      return (
        outcomes[execution.node.id] ?? { status: "succeeded", output: { id: execution.node.id } }
      );
    },
  };
}

/** 造一份最小 DSL。 */
function document(nodes: readonly unknown[], edges: readonly unknown[]): OrchestrationDocument {
  return {
    schema_version: "1.0",
    name: "test",
    nodes: nodes as OrchestrationDocument["nodes"],
    edges: edges as OrchestrationDocument["edges"],
  };
}

const agentNode = (id: string): unknown => ({
  id,
  type: "agent",
  agent: { agent_name: "demo", capability: "run" },
});

describe("编排执行模型", () => {
  it("TC-ORC-EXEC-1：线性流程按顺序跑完并产出最终输出", async () => {
    const executor = fakeExecutor();
    const result = await runOrchestration(
      document(
        [
          agentNode("first"),
          { id: "done", type: "end", output_map: { answer: "{{ nodes.first.output.id }}" } },
        ],
        [{ from: "first", to: "done" }],
      ),
      {},
      { evaluator: fakeEvaluator(), executor },
    );

    expect(result.status).toBe("completed");
    expect(result.outputs).toEqual({ answer: "first" });
    expect(executor.executed).toEqual(["first"]);
    expect(result.node_states.map((state) => `${state.node_id}:${state.status}`)).toEqual([
      "first:succeeded",
      "done:succeeded",
    ]);
  });

  it("TC-ORC-EXEC-2：condition 命中 cases 时只点亮选中的那条边", async () => {
    const executor = fakeExecutor();
    const result = await runOrchestration(
      document(
        [
          { id: "gate", type: "condition", expr: "true", cases: [{ when: "true", to: "yes" }] },
          agentNode("yes"),
          agentNode("no"),
          { id: "done", type: "end" },
        ],
        [
          { from: "gate", to: "yes" },
          { from: "gate", to: "no" },
          { from: "yes", to: "done" },
          { from: "no", to: "done" },
        ],
      ),
      {},
      { evaluator: fakeEvaluator(), executor },
    );

    expect(executor.executed).toEqual(["yes"]);
    expect(result.status).toBe("completed");
    const skipped = result.node_states.find((state) => state.node_id === "no");
    expect(skipped?.status).toBe("skipped");
  });

  it("TC-ORC-EXEC-3：condition 为假时节点跳过、下游全部 skipped", async () => {
    const executor = fakeExecutor();
    const result = await runOrchestration(
      document(
        [
          { id: "gate", type: "condition", expr: "false", cases: [{ when: "true", to: "yes" }] },
          agentNode("yes"),
          { id: "done", type: "end" },
        ],
        [
          { from: "gate", to: "yes" },
          { from: "yes", to: "done" },
        ],
      ),
      {},
      { evaluator: fakeEvaluator(), executor },
    );

    expect(executor.executed).toEqual([]);
    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(20001);
  });

  it("TC-ORC-EXEC-4：边上的条件按声明顺序取第一条为真的边", async () => {
    const executor = fakeExecutor();
    const result = await runOrchestration(
      document(
        [agentNode("start"), agentNode("left"), agentNode("right"), { id: "done", type: "end" }],
        [
          { from: "start", to: "left", condition: "false" },
          { from: "start", to: "right", condition: "true" },
          { from: "left", to: "done" },
          { from: "right", to: "done" },
        ],
      ),
      {},
      { evaluator: fakeEvaluator(), executor },
    );

    expect(executor.executed).toEqual(["start", "right"]);
    expect(result.status).toBe("completed");
  });

  it("TC-ORC-EXEC-5：并行分支的成员由分支自己跑，不被顶层入口提前拉起", async () => {
    const executor = fakeExecutor();
    const result = await runOrchestration(
      document(
        [
          {
            id: "fork",
            type: "parallel",
            aggregation: "collect",
            parallel_branches: [
              { id: "rule", nodes: ["rule_check"], edges: ["rule_edge"] },
              { id: "human", nodes: ["ask_clerk"], edges: ["ask_edge"] },
            ],
          },
          agentNode("rule_check"),
          { id: "rule_edge", type: "transform" },
          agentNode("ask_clerk"),
          { id: "ask_edge", type: "transform" },
          { id: "done", type: "end" },
        ],
        [
          { from: "fork", to: "done" },
          { from: "rule_check", to: "rule_edge" },
          { from: "ask_clerk", to: "ask_edge" },
          { from: "rule_edge", to: "done" },
          { from: "ask_edge", to: "done" },
        ],
      ),
      {},
      { evaluator: fakeEvaluator(), executor },
    );

    // 分支成员只跑一次，且是在 fork 之后。
    expect(executor.executed).toEqual(["rule_check", "ask_clerk"]);
    const fork = result.node_states.find((state) => state.node_id === "fork");
    expect(fork?.status).toBe("succeeded");
    expect(result.status).toBe("completed");
  });

  it("TC-ORC-EXEC-6：节点失败时执行补偿节点，并把整次执行判为失败", async () => {
    const executor = fakeExecutor({
      boom: { status: "failed", error_code: 30001, error_message: "智能体离线" },
    });
    const result = await runOrchestration(
      document(
        [
          {
            id: "boom",
            type: "agent",
            agent: { agent_name: "demo", capability: "run" },
            compensate_with: "undo",
          },
          { id: "undo", type: "agent", agent: { agent_name: "demo", capability: "undo" } },
          { id: "done", type: "end" },
        ],
        [
          { from: "boom", to: "done" },
          { from: "boom", to: "undo" },
        ],
      ),
      {},
      { evaluator: fakeEvaluator(), executor },
    );

    expect(executor.executed).toEqual(["boom", "undo"]);
    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(30001);
    const done = result.node_states.find((state) => state.node_id === "done");
    expect(done?.status).toBe("skipped");
  });

  it("TC-ORC-EXEC-7：没走到任何 end 节点时判为失败（20001）", async () => {
    const executor = fakeExecutor();
    const result = await runOrchestration(
      document([agentNode("only")], []),
      {},
      { evaluator: fakeEvaluator(), executor },
    );

    expect(result.status).toBe("failed");
    expect(result.error_code).toBe(20001);
  });

  it("TC-ORC-EXEC-8：作用域里的 variables 取编排级变量，而不是入口参数", async () => {
    const seen: OrchestrationScope[] = [];
    const executorSpy: OrchestrationNodeExecutor = {
      async execute(execution): Promise<OrchestrationNodeOutcome> {
        seen.push(execution.scope);
        return { status: "succeeded", output: {} };
      },
    };
    const doc = document([agentNode("only")], []);
    await runOrchestration(
      { ...doc, variables: { threshold: { value: 7 } } },
      { order_id: "A-1" },
      { evaluator: fakeEvaluator(), executor: executorSpy },
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]?.variables).toEqual({ threshold: { value: 7 } });
    expect(seen[0]?.inputs).toEqual({ order_id: "A-1" });
  });
});

describe("真值判定", () => {
  it("TC-ORC-TRUTHY-1：把空串、0、false、null、undefined 判为假", () => {
    expect(isTruthy("")).toBe(false);
    expect(isTruthy(0)).toBe(false);
    expect(isTruthy(false)).toBe(false);
    expect(isTruthy(null)).toBe(false);
    expect(isTruthy(undefined)).toBe(false);
    expect(isTruthy("false")).toBe(true);
    expect(isTruthy(1)).toBe(true);
    expect(isTruthy({})).toBe(true);
  });
});

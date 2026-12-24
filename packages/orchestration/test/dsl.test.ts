/**
 * 编排 DSL 语义类型与读图辅助函数的单元测试。
 *
 * 真源：`docs/contracts/orchestration.schema.json`（节点类型枚举）
 *      + `docs/contracts/orchestration.md` §3.1（节点类型）、§7（执行态镜像）。
 */

import {
  ORCHESTRATION_NODE_TYPES,
  incomingEdges,
  nodeIdOf,
  nodeTypeOf,
  outgoingEdges,
  parallelBranchNodeIds,
  toOrchestrationNodes,
  type OrchestrationEdge,
} from "@agentvisor/orchestration";

function edge(from: string, to: string): OrchestrationEdge {
  return { from, to };
}

describe("节点类型枚举", () => {
  it("恰好是契约里的 8 种节点类型", () => {
    expect([...ORCHESTRATION_NODE_TYPES].sort()).toEqual([
      "agent",
      "condition",
      "delay",
      "end",
      "human_approval",
      "parallel",
      "subflow",
      "transform",
    ]);
  });
});

describe("nodeTypeOf / nodeIdOf", () => {
  it("读出类型与 id", () => {
    expect(nodeTypeOf({ id: "a", type: "agent" })).toBe("agent");
    expect(nodeIdOf({ id: "a", type: "agent" })).toBe("a");
  });

  it("非对象返回 undefined", () => {
    expect(nodeTypeOf(null)).toBeUndefined();
    expect(nodeTypeOf("x")).toBeUndefined();
    expect(nodeTypeOf([])).toBeUndefined();
    expect(nodeIdOf(undefined)).toBeUndefined();
  });

  it("类型不是字符串时返回 undefined", () => {
    expect(nodeTypeOf({ id: "a", type: 42 })).toBeUndefined();
    expect(nodeIdOf({ id: 42, type: "agent" })).toBeUndefined();
  });
});

describe("出入边", () => {
  const edges = [edge("a", "b"), edge("a", "c"), edge("b", "c")];

  it("出边保持声明顺序", () => {
    expect(outgoingEdges(edges, "a")).toEqual([edge("a", "b"), edge("a", "c")]);
  });

  it("入边按声明顺序返回", () => {
    expect(incomingEdges(edges, "c")).toEqual([edge("a", "c"), edge("b", "c")]);
  });

  it("没有出边时返回空数组", () => {
    expect(outgoingEdges(edges, "c")).toEqual([]);
    expect(incomingEdges(edges, "a")).toEqual([]);
  });
});

describe("parallelBranchNodeIds", () => {
  it("读出分支声明的节点 id 列表", () => {
    expect(parallelBranchNodeIds({ nodes: ["a", "b"] })).toEqual(["a", "b"]);
  });

  it("未声明节点时返回空数组", () => {
    expect(parallelBranchNodeIds({})).toEqual([]);
  });
});

describe("toOrchestrationNodes", () => {
  it("把生成物的宽投影收窄成语义判别联合", () => {
    const nodes = toOrchestrationNodes([{ id: "a", type: "agent" }]);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]?.id).toBe("a");
    expect(nodes[0]?.type).toBe("agent");
  });

  it("空数组原样返回", () => {
    expect(toOrchestrationNodes([])).toEqual([]);
  });
});

/**
 * 编排 DSL 图算法的单元测试。
 *
 * 真源：`docs/contracts/orchestration.md` §5.1（O-01 无环）、§5.2（O-02 边端点存在）、
 * §5.6（O-06 唯一入口）、§7（执行态镜像里的 `skipped` 语义）。
 */

import {
  analyzeGraph,
  findCycle,
  reachableFrom,
  type OrchestrationEdge,
} from "@agentvisor/orchestration";

function edge(from: string, to: string): OrchestrationEdge {
  return { from, to };
}

describe("findCycle", () => {
  it("无环时返回 null", () => {
    expect(findCycle(["a", "b", "c"], [edge("a", "b"), edge("b", "c")])).toBeNull();
  });

  it("a → b → a 报出的环以 a 开头（O-01 的 node_id 就是它）", () => {
    const cycle = findCycle(["a", "b"], [edge("a", "b"), edge("b", "a")]);
    expect(cycle).not.toBeNull();
    expect(cycle?.[0]).toBe("a");
  });

  it("自环也算环", () => {
    expect(findCycle(["a"], [edge("a", "a")])).not.toBeNull();
  });

  it("三节点环报出完整路径", () => {
    const cycle = findCycle(["a", "b", "c"], [edge("a", "b"), edge("b", "c"), edge("c", "a")]);
    expect(cycle?.length).toBe(3);
  });
});

describe("analyzeGraph", () => {
  it("入度只统计两端都存在的边", () => {
    const analysis = analyzeGraph(["a", "b"], [edge("a", "b"), edge("a", "ghost")]);
    expect(analysis.inDegree.get("b")).toBe(1);
    expect(analysis.inDegree.get("a")).toBe(0);
  });

  it("入口节点 = 入度为 0 的节点", () => {
    const analysis = analyzeGraph(["a", "b", "c"], [edge("b", "c")]);
    expect(analysis.entryNodeIds).toEqual(["a", "b"]);
  });

  it("悬空边被记录，且指明悬空的是起点还是终点", () => {
    const analysis = analyzeGraph(["a"], [edge("a", "ghost"), edge("phantom", "a")]);
    expect(analysis.danglingEdges).toHaveLength(2);
    expect(analysis.danglingEdges[0]?.side).toBe("to");
    expect(analysis.danglingEdges[0]?.missing).toBe("ghost");
    expect(analysis.danglingEdges[1]?.side).toBe("from");
    expect(analysis.danglingEdges[1]?.missing).toBe("phantom");
  });
});

describe("reachableFrom", () => {
  it("从入口可达的节点包含全部下游节点", () => {
    const reachable = reachableFrom(["a"], [edge("a", "b"), edge("b", "c"), edge("x", "y")]);
    expect([...reachable].sort()).toEqual(["a", "b", "c"]);
  });

  it("没有出边时只有入口本身可达", () => {
    expect([...reachableFrom(["a"], [])]).toEqual(["a"]);
  });
});

/**
 * 编排执行期的**图结构解析**（并行分支的归属、子图的入口与出边）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §2.3（`parallel`）、§4（并行与聚合）、
 * §4.1（示例 DSL）。实现见 `src/domain/execution/execution-graph.ts`。
 *
 * 这个文件盯住的是**归属计算**的三件事：
 *
 *   - 分支的**成员集合**怎么算出来（声明的节点 + 被引用的边终点，迭代到不动点）；
 *   - 分支的**内部边**与**出口边**怎么分；
 *   - **嵌套并行**时内外的成员怎么互不重复（同一个节点不能被跑两遍）。
 */

import {
  planAllParallels,
  planParallel,
  planParallelBranch,
  subgraphEntryNodeIds,
  type OrchestrationEdge,
  type OrchestrationNode,
} from "../src/domain/execution";

/** 造一条边。 */
function edge(from: string, to: string): OrchestrationEdge {
  return { from, to };
}

/** 造一个节点（类型不重要，这里只关心 id 与类型）。 */
function node(id: string, type = "agent"): OrchestrationNode {
  return { id, type } as OrchestrationNode;
}

describe("编排图结构解析 · 并行分支规划", () => {
  it("TC-ORC-EXEC-84：分支只声明 `nodes` → 成员就是声明的那些节点", () => {
    const plan = planParallelBranch({ id: "b1", nodes: ["a"] }, [edge("a", "b")]);

    expect(plan.memberNodeIds).toEqual(["a"]);
    // `a → b` 的终点不在成员里 → 它是**出口边**。
    expect(plan.internalEdges).toEqual([]);
    expect(plan.exitEdges).toEqual([edge("a", "b")]);
  });

  it("TC-ORC-EXEC-85：分支没有 `nodes` → 没有成员（引用的终点也得有成员做来源）", () => {
    const plan = planParallelBranch({ id: "b1", edges: ["b"] }, [edge("a", "b")]);

    expect(plan.memberNodeIds).toEqual([]);
  });

  it("TC-ORC-EXEC-86：分支没有 `edges` → 引用集合为空", () => {
    const plan = planParallelBranch({ id: "b1", nodes: ["a", "b"] }, [edge("a", "b")]);

    expect(plan.memberNodeIds).toEqual(["a", "b"]);
    expect(plan.internalEdges).toEqual([edge("a", "b")]);
  });

  it("TC-ORC-EXEC-87：分支没有 `id` → 分支 id 是空串", () => {
    const plan = planParallelBranch({ nodes: ["a"] }, []);

    expect(plan.id).toBe("");
  });

  it("TC-ORC-EXEC-88：链式引用要迭代到不动点（`a → b → c` 里的 c 也要进成员）", () => {
    const plan = planParallelBranch({ id: "b1", nodes: ["a"], edges: ["b", "c"] }, [
      edge("a", "b"),
      edge("b", "c"),
    ]);

    expect([...plan.memberNodeIds].sort()).toEqual(["a", "b", "c"]);
    expect(plan.internalEdges).toEqual([edge("a", "b"), edge("b", "c")]);
  });

  it("TC-ORC-EXEC-89：两端都在分支里的边是内部边，只有一端在的是出口边", () => {
    const plan = planParallelBranch({ id: "b1", nodes: ["a", "b"] }, [
      edge("a", "b"),
      edge("b", "outside"),
    ]);

    expect(plan.internalEdges).toEqual([edge("a", "b")]);
    expect(plan.exitEdges).toEqual([edge("b", "outside")]);
  });

  it("TC-ORC-EXEC-90：并行节点没有 `parallel_branches` → 没有分支，也没有被占有的节点", () => {
    const plan = planParallel({}, []);

    expect(plan.branches).toEqual([]);
    expect(plan.ownedNodeIds.size).toBe(0);
  });

  it("TC-ORC-EXEC-91：`planParallel` 汇总所有分支的成员作为被占有的节点", () => {
    const plan = planParallel(
      {
        parallel_branches: [
          { id: "b1", nodes: ["a"] },
          { id: "b2", nodes: ["b", "c"] },
        ],
      },
      [],
    );

    expect(plan.branches).toHaveLength(2);
    expect([...plan.ownedNodeIds].sort()).toEqual(["a", "b", "c"]);
  });

  it("TC-ORC-EXEC-92：`planAllParallels` 只给 `parallel` 节点建计划", () => {
    const plans = planAllParallels([node("a"), node("fork", "parallel")], []);

    expect([...plans.keys()]).toEqual(["fork"]);
  });

  it("TC-ORC-EXEC-93：嵌套并行时，内层分支的成员与边保持完整", () => {
    // 外层分支只引用**内层并行节点**本身——内层的成员归内层跑。
    const nodes: OrchestrationNode[] = [
      {
        id: "outerP",
        type: "parallel",
        parallel_branches: [{ id: "ob", nodes: ["innerP"] }],
      },
      {
        id: "innerP",
        type: "parallel",
        parallel_branches: [{ id: "ib", nodes: ["m1", "m2"] }],
      },
      node("m1"),
      node("m2"),
    ];
    const edges = [edge("m1", "m2"), edge("m2", "outside")];

    const plans = planAllParallels(nodes, edges);

    const outer = plans.get("outerP");
    expect(outer?.branches[0]?.memberNodeIds).toEqual(["innerP"]);

    const inner = plans.get("innerP");
    expect(inner?.branches[0]?.memberNodeIds).toEqual(["m1", "m2"]);
    expect(inner?.branches[0]?.internalEdges).toEqual([edge("m1", "m2")]);
    expect(inner?.branches[0]?.exitEdges).toEqual([edge("m2", "outside")]);
    expect([...(inner?.ownedNodeIds ?? [])].sort()).toEqual(["m1", "m2"]);
  });

  it("TC-ORC-EXEC-104：外层分支重复声明了内层成员 → 成员归**内层**，外层摘掉", () => {
    // 契约 §9.7：「内层分支的成员**同时**被内层占有，外层必须把内层占有的
    // 节点**摘掉**」——方向不能反。反了就是外层抢内层的成员跑，
    // 内层反而丢掉自己的成员（内层的边随之断掉）。
    const nodes: OrchestrationNode[] = [
      {
        id: "outerP",
        type: "parallel",
        parallel_branches: [{ id: "ob", nodes: ["innerP", "m1"] }],
      },
      {
        id: "innerP",
        type: "parallel",
        parallel_branches: [{ id: "ib", nodes: ["m1", "m2"] }],
      },
      node("m1"),
      node("m2"),
    ];
    const edges = [edge("m1", "m2")];

    const plans = planAllParallels(nodes, edges);

    const outer = plans.get("outerP");
    // 外层只剩内层并行节点本身——`m1` 归内层跑。
    expect(outer?.branches[0]?.memberNodeIds).toEqual(["innerP"]);
    expect([...(outer?.ownedNodeIds ?? [])].sort()).toEqual(["innerP"]);

    const inner = plans.get("innerP");
    // 内层的成员**完整**：不能被外层抢走。
    expect(inner?.branches[0]?.memberNodeIds).toEqual(["m1", "m2"]);
    expect(inner?.branches[0]?.internalEdges).toEqual([edge("m1", "m2")]);
    expect([...(inner?.ownedNodeIds ?? [])].sort()).toEqual(["m1", "m2"]);
  });

  it("TC-ORC-EXEC-105：三层嵌套 → 外层摘的是**内层子树**占有的节点", () => {
    // 孙层占有的 `m3` 被中层声明过、外层也声明过——它只能归孙层跑。
    // 外层若只摘**直接**内层（中层）的成员，`m3` 就会被跑两遍。
    const nodes: OrchestrationNode[] = [
      {
        id: "outerP",
        type: "parallel",
        parallel_branches: [{ id: "ob", nodes: ["midP", "m3"] }],
      },
      {
        id: "midP",
        type: "parallel",
        parallel_branches: [{ id: "mb", nodes: ["innerP", "m3"] }],
      },
      {
        id: "innerP",
        type: "parallel",
        parallel_branches: [{ id: "ib", nodes: ["m3"] }],
      },
      node("m3"),
    ];

    const plans = planAllParallels(nodes, []);

    expect(plans.get("outerP")?.branches[0]?.memberNodeIds).toEqual(["midP"]);
    expect(plans.get("midP")?.branches[0]?.memberNodeIds).toEqual(["innerP"]);
    expect(plans.get("innerP")?.branches[0]?.memberNodeIds).toEqual(["m3"]);
    expect([...(plans.get("innerP")?.ownedNodeIds ?? [])].sort()).toEqual(["m3"]);
  });

  it("TC-ORC-EXEC-94：子图入口是**内部入度为 0** 的成员", () => {
    const entries = subgraphEntryNodeIds(["a", "b", "c"], [edge("a", "b"), edge("x", "c")]);

    // `x → c` 的来源不在成员里 → 不算内部入边，c 仍是入口。
    expect(entries).toEqual(["a", "c"]);
  });

  it("TC-ORC-EXEC-95：子图没有边 → 所有成员都是入口", () => {
    const entries = subgraphEntryNodeIds(["a", "b"], []);

    expect(entries).toEqual(["a", "b"]);
  });
});

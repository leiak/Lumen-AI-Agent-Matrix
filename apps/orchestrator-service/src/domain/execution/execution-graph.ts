/**
 * 编排执行期的**图结构解析**：并行分支的归属、子图的入口与出边。
 *
 * 契约依据：`docs/contracts/orchestration.md` §2.3（`parallel`）、§4（并行与聚合）、
 * §4.1（示例 DSL）；`docs/contracts/orchestration.schema.json` 的
 * `parallel_branches`（`id` / `nodes` / `edges`）。
 *
 * ## 并行分支的"引用"到底指什么
 *
 * 契约 §2.3 写的是：「分支的 `nodes`/`edges` 是对**顶层节点与边的引用**，
 * 节点与边仍定义在顶层」。但顶层 `edges` 的形状是 `{from, to, condition, label}`——
 * **没有 `id`**，所以"引用一条边"没法用 id。
 *
 * §4.1 的示例给出了答案：
 *
 * ```json
 * { "id": "rule", "nodes": ["rule_check"], "edges": ["rule_edge"] }
 * ```
 *
 * `rule_edge` 是**节点 id**——它是顶层边 `rule_check → rule_edge` 的**终点**。
 * 因此本文件采用的解释是：
 *
 *   - `nodes` 里是**节点 id**（分支显式声明的成员）；
 *   - `edges` 里是**顶层边的终点节点 id**（分支引用"以它为终点的边"）；
 *     被引用的那个终点节点**同时成为分支成员**。
 *
 * 于是示例里的分支 `rule` = 节点 `{rule_check, rule_edge}` + 内部边 `rule_check → rule_edge`，
 * 而 `rule_edge → done` 是**分支出口边**（起点在分支内、终点在分支外）。
 *
 * 这条解释同时满足契约里"顶层 `edges` 是唯一的边定义处，分支只做引用"。
 * 冲突台账 C-124 记录了这条解释的来龙去脉。
 *
 * ## 为什么"分支成员"要被顶层调度**排除**
 *
 * 若不排除，示例里的 `rule_check` / `ask_clerk`（入度为 0）会被当成
 * **顶层入口节点**提前跑起来——`parallel` 节点还没执行，分支就开始了。
 *
 * 所以：被 `parallel` 节点"占有"的节点由**分支自己的子图调度器**跑，
 * 顶层调度器完全看不见它们。
 */

import type { OrchestrationEdge, OrchestrationNode } from "./execution-types";

/** 并行分支在 DSL 里的原始形状（`parallel_branches[]` 的一项）。 */
export interface OrchestrationParallelBranchInput {
  readonly id?: string;
  readonly nodes?: readonly string[];
  readonly edges?: readonly string[];
}

/** 一个并行分支的解析结果。 */
export interface ParallelBranchPlan {
  /** 分支 id（聚合结果的键，`all` 策略下是对象键、`collect` 策略下是数组下标序）。 */
  readonly id: string;
  /** 分支内的节点 id（`nodes` 声明的 + `edges` 引用到的终点）。 */
  readonly memberNodeIds: readonly string[];
  /** 分支内部的边（两端都在分支内）。 */
  readonly internalEdges: readonly OrchestrationEdge[];
  /** 分支的出口边（起点在分支内、终点在分支外）。 */
  readonly exitEdges: readonly OrchestrationEdge[];
}

/** 一个 `parallel` 节点的解析结果。 */
export interface ParallelPlan {
  readonly branches: readonly ParallelBranchPlan[];
  /** 被本 `parallel` 节点**占有**的节点 id（顶层调度不再直接跑它们）。 */
  readonly ownedNodeIds: ReadonlySet<string>;
}

/**
 * 解析一个并行分支。
 *
 * 成员集合的计算是**不动点迭代**：分支可能是链式的
 * （`nodes: ["a"]`、`edges: ["b", "c"]`，对应 `a → b → c`），
 * 一遍扫描只能认出 `b`，必须迭代到不再变化才能把 `c` 也拉进来。
 */
export function planParallelBranch(
  branch: OrchestrationParallelBranchInput,
  edges: readonly OrchestrationEdge[],
): ParallelBranchPlan {
  const declared = new Set(branch.nodes ?? []);
  const refs = new Set(branch.edges ?? []);
  const members = new Set<string>(declared);

  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of edges) {
      if (members.has(edge.from) && refs.has(edge.to) && !members.has(edge.to)) {
        members.add(edge.to);
        changed = true;
      }
    }
  }

  const internalEdges: OrchestrationEdge[] = [];
  const exitEdges: OrchestrationEdge[] = [];
  for (const edge of edges) {
    if (!members.has(edge.from)) {
      continue;
    }
    if (members.has(edge.to)) {
      internalEdges.push(edge);
    } else {
      exitEdges.push(edge);
    }
  }

  return {
    id: branch.id ?? "",
    memberNodeIds: [...members],
    internalEdges,
    exitEdges,
  };
}

/** 解析一个 `parallel` 节点的全部分支。 */
export function planParallel(
  node: {
    readonly parallel_branches?: readonly OrchestrationParallelBranchInput[];
  },
  edges: readonly OrchestrationEdge[],
): ParallelPlan {
  const branches = (node.parallel_branches ?? []).map((branch) =>
    planParallelBranch(branch, edges),
  );
  const ownedNodeIds = new Set<string>();
  for (const branch of branches) {
    for (const id of branch.memberNodeIds) {
      ownedNodeIds.add(id);
    }
  }
  return { branches, ownedNodeIds };
}

/**
 * 解析**全部** `parallel` 节点，并解决"嵌套并行"的归属。
 *
 * 嵌套（一个 `parallel` 节点自己在某个分支里）时，内层分支的成员
 * **同时**被内层 `parallel` 占有。契约 §9.7 写的是「**外层**必须把
 * 内层占有的节点**摘掉**」——**方向不能反**。
 *
 * 反了会怎样：外层分支把内层的成员抢过来跑，内层分支反而丢掉自己的成员。
 * 举个具体的：外层分支声明 `nodes: ["innerP", "m1"]`，内层分支声明
 * `nodes: ["m1", "m2"]`。按契约，`m1` 归内层跑，外层只留 `innerP`；
 * 方向反了则变成外层跑 `m1`、内层只剩 `m2`——内层的边 `m1 → m2` 断了，
 * 内层分支的入度判定也跟着错。
 *
 * 做法：先各自独立解析，再**由内向外**收敛——内层先摘掉更内层的成员，
 * 外层再摘掉内层**收敛后**的成员（否则三层嵌套时外层摘的是内层的旧集合）。
 */
export function planAllParallels(
  nodes: readonly OrchestrationNode[],
  edges: readonly OrchestrationEdge[],
): Map<string, ParallelPlan> {
  const plans = new Map<string, ParallelPlan>();
  for (const node of nodes) {
    if (node.type === "parallel") {
      plans.set(node.id, planParallel(node, edges));
    }
  }

  const innerOf = findInnerParallels(plans);

  // 每个 `parallel` 的**整棵内层子树**占有的节点（用于摘除）。
  const subtree = new Map<string, ReadonlySet<string>>();

  for (const id of orderInnermostFirst(plans, innerOf)) {
    const plan = plans.get(id);
    if (plan === undefined) {
      continue;
    }
    // 摘掉的是**内层子树**占有的节点——不是只有直接内层：
    // 三层嵌套时，外层若只摘直接内层的成员，孙层占有的节点仍会被跑两遍。
    const excluded = new Set<string>();
    for (const innerId of innerOf.get(id) ?? []) {
      for (const member of subtree.get(innerId) ?? []) {
        excluded.add(member);
      }
    }
    const branches =
      excluded.size === 0
        ? plan.branches
        : plan.branches.map((branch) => dropMembers(branch, excluded));
    const ownedNodeIds = new Set<string>();
    for (const branch of branches) {
      for (const member of branch.memberNodeIds) {
        ownedNodeIds.add(member);
      }
    }
    plans.set(id, { branches, ownedNodeIds });
    const subtreeOwned = new Set(ownedNodeIds);
    for (const innerId of innerOf.get(id) ?? []) {
      for (const member of subtree.get(innerId) ?? []) {
        subtreeOwned.add(member);
      }
    }
    subtree.set(id, subtreeOwned);
  }

  return plans;
}

/**
 * 找出每个 `parallel` 节点的**内层** `parallel`。
 *
 * 判据：该 `parallel` 节点的分支成员里出现了另一个 `parallel` 节点——
 * 那个就是它的内层（内层的成员归内层跑，外层必须让出）。
 */
function findInnerParallels(plans: ReadonlyMap<string, ParallelPlan>): Map<string, string[]> {
  const innerOf = new Map<string, string[]>();
  for (const [id, plan] of plans) {
    const inners: string[] = [];
    for (const branch of plan.branches) {
      for (const member of branch.memberNodeIds) {
        if (member !== id && plans.has(member) && !inners.includes(member)) {
          inners.push(member);
        }
      }
    }
    innerOf.set(id, inners);
  }
  return innerOf;
}

/** 嵌套深度（内层为 0）。环按最浅处理，避免无限递归。 */
function nestingDepth(
  id: string,
  innerOf: ReadonlyMap<string, readonly string[]>,
  cache: Map<string, number>,
  visiting: Set<string>,
): number {
  const cached = cache.get(id);
  if (cached !== undefined) {
    return cached;
  }
  if (visiting.has(id)) {
    return 0;
  }
  visiting.add(id);
  let depth = 0;
  for (const inner of innerOf.get(id) ?? []) {
    depth = Math.max(depth, nestingDepth(inner, innerOf, cache, visiting) + 1);
  }
  visiting.delete(id);
  cache.set(id, depth);
  return depth;
}

/**
 * **由内向外**排序：嵌套深度小的（更内层）先收敛。
 *
 * 顺序不能反——外层要摘的是内层**收敛后**的成员集合；外层先跑的话，
 * 摘到的是内层的原始成员集合，三层嵌套时孙层的成员就漏了。
 */
function orderInnermostFirst(
  plans: ReadonlyMap<string, ParallelPlan>,
  innerOf: ReadonlyMap<string, readonly string[]>,
): string[] {
  const cache = new Map<string, number>();
  const visiting = new Set<string>();
  const depthOf = (id: string): number => nestingDepth(id, innerOf, cache, visiting);
  return [...plans.keys()].sort((a, b) => depthOf(a) - depthOf(b));
}

/** 从一个分支里摘掉被排除的成员，并同步收敛内部边与出口边。 */
function dropMembers(
  branch: ParallelBranchPlan,
  excluded: ReadonlySet<string>,
): ParallelBranchPlan {
  const memberNodeIds = branch.memberNodeIds.filter((nodeId) => !excluded.has(nodeId));
  const memberSet = new Set(memberNodeIds);
  return {
    ...branch,
    memberNodeIds,
    internalEdges: branch.internalEdges.filter(
      (edge) => memberSet.has(edge.from) && memberSet.has(edge.to),
    ),
    exitEdges: branch.exitEdges.filter((edge) => memberSet.has(edge.from)),
  };
}

/**
 * 子图的**入口节点**（内部入度为 0 的成员）。
 *
 * 与 O-06 的顶层入口判定是同一套算法（`analyzeGraph`），只是作用在子图的边集合上。
 */
export function subgraphEntryNodeIds(
  memberNodeIds: readonly string[],
  edges: readonly OrchestrationEdge[],
): string[] {
  const members = new Set(memberNodeIds);
  const hasIncoming = new Set<string>();
  for (const edge of edges) {
    if (members.has(edge.from) && members.has(edge.to)) {
      hasIncoming.add(edge.to);
    }
  }
  return memberNodeIds.filter((id) => !hasIncoming.has(id));
}

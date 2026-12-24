/**
 * 编排 DSL 的**图算法**。
 *
 * 契约依据：`docs/contracts/orchestration.md` §5.1 ~ §5.3、§5.6
 * （O-01 无环、O-02 边端点存在、O-03 至少一个 `end`、O-06 唯一入口）。
 *
 * ## 为什么这些算法住在**包**里，而不是某个 app 里
 *
 * 它们被**两个进程**需要：
 *
 *   - `apps/api` —— 校验 DSL（保存前、提交前各一次，ADR-0004 决策 6）；
 *   - `apps/orchestrator-service` —— 执行 DSL（从入口节点沿边推进）。
 *
 * ES-04 禁止 `apps/` 互相 import，因此共享的纯函数只能住在 `packages/`。
 * ADR-0017「影响与后果 → 负面」也点名了这个做法：
 * 「缓解手段是**共享纯函数**（DSL 解析、图算法、节点语义），
 * 让差异只存在于『如何解释 DSL』这一层」。
 *
 * ## 为什么判定与执行要共用同一份图算法
 *
 * 校验说"这是一张 DAG、入口是 X"，执行说"我从 X 开始跑"——
 * 如果这两处各自实现一遍环检测与入口计算，**迟早会漂移**：
 * 校验放过的图在执行时可能走进死循环。
 * 一份实现，两个用途，是这里唯一能长期守住的做法。
 */

import type { OrchestrationEdge } from "./dsl";

/** 一条**悬空边**（端点指向不存在的节点）。 */
export interface DanglingEdge {
  readonly edge: OrchestrationEdge;
  /** 悬空的是起点还是终点。 */
  readonly side: "from" | "to";
  /** 指向的、不存在的节点 id。 */
  readonly missing: string;
}

/** 图分析结果。 */
export interface GraphAnalysis {
  /** 全部节点 id（按声明顺序）。 */
  readonly nodeIds: readonly string[];
  /** 每个节点的入度。 */
  readonly inDegree: ReadonlyMap<string, number>;
  /** 入口节点（入度为 0）。 */
  readonly entryNodeIds: readonly string[];
  /** 环上的节点 id（存在环时）；`null` 表示无环。 */
  readonly cycle: readonly string[] | null;
  /** 端点不存在的边。 */
  readonly danglingEdges: readonly DanglingEdge[];
}

/** 从节点 id 列表建邻接表（只保留两端都存在的边）。 */
function buildAdjacency(
  nodeIds: readonly string[],
  edges: readonly OrchestrationEdge[],
): Map<string, string[]> {
  const known = new Set(nodeIds);
  const adjacency = new Map<string, string[]>();
  for (const id of nodeIds) {
    adjacency.set(id, []);
  }
  for (const edge of edges) {
    if (!known.has(edge.from) || !known.has(edge.to)) {
      continue;
    }
    adjacency.get(edge.from)?.push(edge.to);
  }
  return adjacency;
}

/**
 * 找出一个环（如果有）。
 *
 * 用三色 DFS：白（未访问）/ 灰（在当前路径上）/ 黑（已完成）。
 * 遇到指向**灰色**节点的边即构成环，环上的节点 = 当前路径上从该节点起的片段。
 *
 * 返回的数组**第一个元素是环的起点**——它也是 O-01 报错时用的 `node_id`
 * （契约测试 `TC-ORC-O01-1` 要求 `a → b → a` 报出 `node_id = "a"`）。
 */
export function findCycle(
  nodeIds: readonly string[],
  edges: readonly OrchestrationEdge[],
): string[] | null {
  const adjacency = buildAdjacency(nodeIds, edges);
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  for (const id of nodeIds) {
    color.set(id, WHITE);
  }
  const path: string[] = [];

  const visit = (id: string): string[] | null => {
    color.set(id, GRAY);
    path.push(id);
    for (const next of adjacency.get(id) ?? []) {
      const state = color.get(next);
      if (state === GRAY) {
        const start = path.indexOf(next);
        return path.slice(start === -1 ? 0 : start);
      }
      if (state === WHITE) {
        const found = visit(next);
        if (found !== null) {
          return found;
        }
      }
    }
    path.pop();
    color.set(id, BLACK);
    return null;
  };

  for (const id of nodeIds) {
    if (color.get(id) === WHITE) {
      const found = visit(id);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}

/**
 * 分析一张编排图。
 *
 * 全部计算都**只依赖节点 id 集合与边集合**，不依赖节点的其它字段——
 * 这样它既能用于"校验一张还没确认合法的图"，也能用于"执行一张已确认合法的图"。
 */
export function analyzeGraph(
  nodeIds: readonly string[],
  edges: readonly OrchestrationEdge[],
): GraphAnalysis {
  const known = new Set(nodeIds);

  const danglingEdges: DanglingEdge[] = [];
  for (const edge of edges) {
    if (!known.has(edge.from)) {
      danglingEdges.push({ edge, side: "from", missing: edge.from });
    }
    if (!known.has(edge.to)) {
      danglingEdges.push({ edge, side: "to", missing: edge.to });
    }
  }

  const inDegree = new Map<string, number>();
  for (const id of nodeIds) {
    inDegree.set(id, 0);
  }
  // 只有**两端都存在**的边才计入入度：悬空边的终点根本不是节点，
  // 把它算进入度会让入口判定失真。
  for (const edge of edges) {
    if (!known.has(edge.from) || !known.has(edge.to)) {
      continue;
    }
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const entryNodeIds = nodeIds.filter((id) => (inDegree.get(id) ?? 0) === 0);

  return {
    nodeIds,
    inDegree,
    entryNodeIds,
    cycle: findCycle(nodeIds, edges),
    danglingEdges,
  };
}

/**
 * 从入口节点出发可达的节点集合。
 *
 * 执行侧用它判断"哪些节点会被跑到"——没被跑到的节点在执行态镜像里
 * 标成 `skipped`（编排契约 §7）。
 */
export function reachableFrom(
  entryNodeIds: readonly string[],
  edges: readonly OrchestrationEdge[],
): Set<string> {
  // 邻接表按**边的两端**建，而不是按入口节点建——
  // 入口只是起点，图上的其它节点同样要能走到。
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const list = adjacency.get(edge.from);
    if (list === undefined) {
      adjacency.set(edge.from, [edge.to]);
    } else {
      list.push(edge.to);
    }
  }
  const reachable = new Set<string>(entryNodeIds);
  const queue = [...entryNodeIds];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    for (const next of adjacency.get(current) ?? []) {
      if (!reachable.has(next)) {
        reachable.add(next);
        queue.push(next);
      }
    }
  }
  return reachable;
}

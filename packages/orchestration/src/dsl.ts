/**
 * 编排 DSL 的**语义类型**。
 *
 * ## 与生成物的关系
 *
 * 契约真源是 `docs/contracts/orchestration.schema.json`，
 * 它的**结构形状**由生成物 `packages/protocol/src/generated/orchestration-schema.ts`
 * 投影而来（ES-03 / ES-05）。本文件**不重新定义**结构，只做两件事：
 *
 *   ① 把节点类型**收窄成判别联合**（`type` 是判别式），
 *      让"按节点类型分支"的代码在编译期就分得清；
 *   ② 给出若干**读图用的纯函数**（入口节点、出边、并行分支的节点集合）。
 *
 * 收窄用的类型全部从生成物**派生**（`OrchestrationDslNodesItem["type"]`），
 * 因此真源里加了一个节点类型，这里会**立刻编译报错**——
 * 而不是等到运行时才发现"有个节点类型没人处理"。
 */

import type {
  OrchestrationDsl,
  OrchestrationDslEdgesItem,
  OrchestrationDslNodesItem,
  OrchestrationDslNodesItemAgent,
} from "@agentvisor/protocol";

/** 整份 DSL 文档（生成物的机械投影）。 */
export type OrchestrationDocument = OrchestrationDsl;

/** 节点类型（生成物派生）。 */
export type OrchestrationNodeType = OrchestrationDslNodesItem["type"];

/** 边（生成物的机械投影）。 */
export type OrchestrationEdge = OrchestrationDslEdgesItem;

/** 并行聚合策略。 */
export type OrchestrationAggregation = "all" | "any" | "collect";

/**
 * 节点里"引用智能体"的部分。
 *
 * 直接**派生**自生成物（不重新定义形状）——真源里改了字段名，这里立刻编译报错。
 */
export type OrchestrationAgentRef = OrchestrationDslNodesItemAgent;

/** 节点重试策略。 */
export interface OrchestrationRetry {
  readonly max_attempts?: number;
  readonly backoff_ms?: number;
  readonly backoff_multiplier?: number;
  readonly max_backoff_ms?: number;
  readonly retry_on?: readonly number[];
}

/**
 * `agent` 节点。
 *
 * `agent` 字段**保持可选**——真源把它声明在 `properties` 里，
 * "只有 `type=agent` 才必须有 `agent`"这条**跨类型条件必填**由平台规则 O-04 兜底
 * （见 `docs/contracts/orchestration.md` §5.4）。
 */
export interface OrchestrationAgentNode extends Omit<OrchestrationDslNodesItem, "type"> {
  readonly type: "agent";
}

/** `condition` 节点。 */
export interface OrchestrationConditionNode extends Omit<OrchestrationDslNodesItem, "type"> {
  readonly type: "condition";
}

/** `parallel` 节点。 */
export interface OrchestrationParallelNode extends Omit<OrchestrationDslNodesItem, "type"> {
  readonly type: "parallel";
}

/** `human_approval` 节点。 */
export interface OrchestrationHumanApprovalNode extends Omit<OrchestrationDslNodesItem, "type"> {
  readonly type: "human_approval";
}

/** `delay` 节点。 */
export interface OrchestrationDelayNode extends Omit<OrchestrationDslNodesItem, "type"> {
  readonly type: "delay";
}

/** `transform` 节点。 */
export interface OrchestrationTransformNode extends Omit<OrchestrationDslNodesItem, "type"> {
  readonly type: "transform";
}

/** `subflow` 节点。 */
export interface OrchestrationSubflowNode extends Omit<OrchestrationDslNodesItem, "type"> {
  readonly type: "subflow";
}

/** `end` 节点。 */
export interface OrchestrationEndNode extends Omit<OrchestrationDslNodesItem, "type"> {
  readonly type: "end";
}

/** 节点（判别联合）。 */
export type OrchestrationNode =
  | OrchestrationAgentNode
  | OrchestrationConditionNode
  | OrchestrationParallelNode
  | OrchestrationHumanApprovalNode
  | OrchestrationDelayNode
  | OrchestrationTransformNode
  | OrchestrationSubflowNode
  | OrchestrationEndNode;

/**
 * 把生成物的**宽投影**收窄成语义**判别联合**。
 *
 * 生成物是 JSON Schema 的机械投影：`type` 是一个**联合类型**，所有其它字段都可选。
 * 语义联合把 `type` 变成判别式，好让"按节点类型分支"的代码在编译期分得清。
 *
 * ## 为什么不写 `nodes as readonly OrchestrationNode[]`
 *
 * 那是一次**向上转型**——它能让编译通过，但把"这个节点的 `type` 真的是 `agent` 吗"
 * 这个问题的答案藏进了断言里，调用方拿到的类型就不再是真相。
 *
 * 这里改成**逐个重建**：按 `type` 分派，构造出类型正确的判别联合成员。
 * 字段一个不落（用 `...rest` 带走），只有 `type` 被换成**收窄后的字面量**。
 * 生成物若新增一个节点类型，这里的 `never` 分支会**编译报错**——
 * 强制我们同步更新语义联合，而不是悄悄漏掉一种节点。
 */
export function toOrchestrationNodes(
  nodes: readonly OrchestrationDslNodesItem[],
): readonly OrchestrationNode[] {
  return nodes.map(toOrchestrationNode);
}

/** 单个节点的收窄（见 `toOrchestrationNodes` 的说明）。 */
function toOrchestrationNode(node: OrchestrationDslNodesItem): OrchestrationNode {
  const { type, ...rest } = node;
  switch (type) {
    case "agent":
      return { ...rest, type };
    case "condition":
      return { ...rest, type };
    case "parallel":
      return { ...rest, type };
    case "human_approval":
      return { ...rest, type };
    case "delay":
      return { ...rest, type };
    case "transform":
      return { ...rest, type };
    case "subflow":
      return { ...rest, type };
    case "end":
      return { ...rest, type };
    default: {
      // 生成物新增了节点类型而语义联合没跟上——**编译期**炸，而不是运行期踩空。
      const exhaustive: never = type;
      return exhaustive;
    }
  }
}

/** 全部节点类型（便于遍历与穷举检查）。 */
export const ORCHESTRATION_NODE_TYPES: readonly OrchestrationNodeType[] = [
  "agent",
  "condition",
  "parallel",
  "human_approval",
  "delay",
  "transform",
  "subflow",
  "end",
];

/** 读一个节点对象上的 `type`（非对象 → `undefined`）。 */
export function nodeTypeOf(node: unknown): OrchestrationNodeType | undefined {
  if (node === null || typeof node !== "object" || Array.isArray(node)) {
    return undefined;
  }
  const type = (node as { type?: unknown }).type;
  return typeof type === "string" ? (type as OrchestrationNodeType) : undefined;
}

/** 节点 id（非对象 → `undefined`）。 */
export function nodeIdOf(node: unknown): string | undefined {
  if (node === null || typeof node !== "object" || Array.isArray(node)) {
    return undefined;
  }
  const id = (node as { id?: unknown }).id;
  return typeof id === "string" ? id : undefined;
}

/** 取某个节点 id 的**全部出边**（保持 DSL 里的声明顺序）。 */
export function outgoingEdges(
  edges: readonly OrchestrationEdge[],
  nodeId: string,
): OrchestrationEdge[] {
  return edges.filter((edge) => edge.from === nodeId);
}

/** 取某个节点 id 的**全部入边**。 */
export function incomingEdges(
  edges: readonly OrchestrationEdge[],
  nodeId: string,
): OrchestrationEdge[] {
  return edges.filter((edge) => edge.to === nodeId);
}

/**
 * 并行分支声明里的节点集合。
 *
 * 分支的 `nodes` 是**节点 id 列表**（不是节点对象）——
 * 分支内部的边写在 `edges` 里，同样是 `"from→to"` 的字符串形式。
 */
export function parallelBranchNodeIds(branch: {
  readonly nodes?: readonly string[];
}): readonly string[] {
  return branch.nodes ?? [];
}

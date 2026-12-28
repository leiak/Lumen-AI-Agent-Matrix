/**
 * 项目拓扑（V-04）。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `Topology` / `TopologyNode` /
 * `TopologyEdge` schema 与 `docs/platform/console-views.md` §6。
 *
 * ## 过滤分两处，这是契约决定的
 *
 * | 过滤维度     | 走哪里               | 理由                                        |
 * | ------------ | -------------------- | ------------------------------------------- |
 * | **节点类型** | 服务端（`node_type`）| 端点会**连带去掉**已消失的边（AI-30 / C-142） |
 * | **状态**     | 本地                 | `status` **不在**契约的过滤参数里            |
 *
 * 本地过滤状态**不重发请求**——否则每点一次状态筛选就多一次拓扑查询。
 */
import type { ApiClient } from "./client";

/** 节点类型（契约闭集，C-142）。 */
export type TopologyNodeType = "project" | "environment" | "agent" | "capability" | "dependency";

/** 连线类型（契约闭集，C-142）。 */
export type TopologyEdgeKind = "deploys" | "invokes" | "depends_on";

export interface TopologyNode {
  readonly id: string;
  readonly type: TopologyNodeType;
  readonly label: string;
  /** 观测态徽章（智能体节点取作用域内**最坏**的 `runtime_status`）。 */
  readonly status?: string;
  /** 自由形状 → 悬浮卡片的内容。 */
  readonly metrics?: Record<string, unknown>;
  /** 自由形状 → 画布布局的初始位置。 */
  readonly position?: Record<string, unknown>;
}

export interface TopologyEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly kind: TopologyEdgeKind;
  readonly label?: string;
}

export interface Topology {
  readonly nodes: readonly TopologyNode[];
  readonly edges: readonly TopologyEdge[];
}

export interface TopologyQuery {
  /** 环境 **id**（`env_` + 26 位 ULID，**不是环境名**）。 */
  environment?: string;
  /** 只保留这一类节点；端点已消失的边**连带去掉**。 */
  node_type?: TopologyNodeType;
}

/** 读取项目拓扑。 */
export async function getTopology(
  client: ApiClient,
  projectId: string,
  query: TopologyQuery = {},
  signal?: AbortSignal,
): Promise<Topology> {
  return client.request<Topology>(`/v1/projects/${projectId}/topology`, {
    query: { ...query },
    signal,
  });
}

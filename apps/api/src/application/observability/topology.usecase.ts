/**
 * 拓扑图用例（`GET /v1/projects/{project_id}/topology`）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `getTopology`（`Topology` / `TopologyNode` /
 *     `TopologyEdge` 三个 schema 与两个查询参数）；
 *   - `docs/contracts/api-index.md` §4 第 46 行（权限点 `topology:read`）；
 *   - `docs/adr/0003-postgresql-over-neo4j.md`（层级：项目 → 环境 → 智能体 → 能力 → 依赖）；
 *   - `docs/platform/console-views.md` §6（V-04 拓扑视图；CV-17 / CV-18）；
 *   - `docs/conflict-ledger.md` C-142（节点与边的语义裁决，TC-TOPO-1 ~ TC-TOPO-3）。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器（ES-10 / ES-11 / ES-12）。
 *
 * ## 节点与边的语义（C-142）
 *
 * | 节点类型   | id 来源            | 含义                                                     |
 * | ---------- | ------------------ | -------------------------------------------------------- |
 * | `project`  | `projects.id`      | 项目根节点，恒有且仅有一个                                 |
 * | `environment` | `environments.id` | 项目下的环境                                             |
 * | `agent`    | `agents.id`        | **在当前作用域内**有部署的智能体                          |
 * | `capability` | `capabilities.id` | 作用域内部署所用版本上声明的能力                          |
 * | `dependency` | `agents.id`      | 出现在依赖图里、但**不在作用域内**的智能体（外部依赖）    |
 *
 * | 边类型      | 起点 → 终点              | 来源                                        |
 * | ----------- | ------------------------ | ------------------------------------------- |
 * | `deploys`   | project → environment     | `environments`                              |
 * | `deploys`   | environment → agent       | `agent_deployments`                         |
 * | `deploys`   | agent → capability        | `capabilities`（部署所用版本）              |
 * | `depends_on`| agent → agent/dependency  | `agent_dependencies` 且 `kind='business_dep'`（**声明依赖**） |
 * | `invokes`   | agent → agent/dependency  | `agent_dependencies` 且 `kind='runtime_dep'`（**观测依赖**）   |
 *
 * ## 为什么 `runtime_dep` 映射成 `invokes` 而不是 `depends_on`
 *
 * DDL 的两类依赖**必须**在拓扑里可区分（TC-TOPO-3：二者不得互相覆盖或合并），
 * 而 openapi 的边类型闭集只有三个。若把两类都映射成 `depends_on`，
 * 「声明依赖」与「观测依赖」就只剩 `label` 一个区分手段，
 * 控制台的图例也就画不出「实线 = 声明、虚线 = 观测」（CV-18 / CV-16）。
 * 把观测依赖映射到 `invokes` 之后，两类依赖落在**不同的边类型**上，
 * 线型天然可分。
 *
 * ## 为什么依赖边落在**智能体**层而不是能力层
 *
 * `agent_dependencies` 是**项目级**的（没有环境维度，也没有版本维度），
 * 而能力挂在**版本**上（`capabilities.agent_version_id`）。
 * 同一个智能体在一个项目里可能同时部署着多个版本，
 * 此时「(智能体, 能力名)」会**一对多**地落到多条 `capabilities` 行上——
 * 能力级的依赖边将无从确定唯一端点。
 * 因此依赖边落在智能体层，能力名写进边的 `label`：
 * 拓扑不丢信息（看得到是哪两个能力），也不会**发散**成一团多义边。
 *
 * ## 为什么 `environment` 过滤**不**裁掉依赖边
 *
 * `agent_dependencies` 没有环境维度。过滤环境只该回答
 * 「这个环境里部署了谁」，不该回答「这个环境里谁依赖谁」——
 * 后者按环境过滤会**漏报**依赖，而依赖是项目级事实。
 * 所以过滤只影响**部署维度**（环境节点 + 部署边 + 由部署展开的智能体 / 能力节点），
 * 依赖边保持完整；依赖端点若不在过滤后的作用域内，按 `dependency` 节点渲染。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  TopologyAgentRow,
  TopologyCapabilityRow,
  TopologyDependencyRow,
  TopologyDeploymentRow,
  TopologyEdgeKind,
  TopologyEnvironmentRow,
  TopologyNodeType,
  TopologyProjectRow,
  TopologyRepository,
} from "./topology.repository";

/** 节点类型闭集（openapi `TopologyNode.type`）。 */
export const TOPOLOGY_NODE_TYPES: readonly TopologyNodeType[] = [
  "project",
  "environment",
  "agent",
  "capability",
  "dependency",
];

/**
 * 运行态的**严重度序**：越靠前越"坏"。
 *
 * 智能体节点只有一个 `status`，而它可能被部署在多个环境 / 多个版本上，
 * 各自的 `runtime_status` 未必相同。取**最坏**的那个——
 * 徽章是"有没有问题"的信号，最坏的部署最值得被看见。
 *
 * `unknown`（没有观测数据）排在 `disabled`（人工停用）之前：
 * 「看不到」比「已停用」更值得追问。
 */
const RUNTIME_STATUS_SEVERITY: readonly string[] = [
  "offline",
  "degraded",
  "unknown",
  "disabled",
  "online",
];

/** 拓扑节点（openapi `TopologyNode`）。 */
export interface TopologyNodeView {
  readonly id: string;
  readonly type: TopologyNodeType;
  readonly label: string;
  readonly status?: string;
  readonly metrics?: Record<string, unknown>;
}

/** 拓扑边（openapi `TopologyEdge`）。 */
export interface TopologyEdgeView {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly kind: TopologyEdgeKind;
  readonly label?: string;
}

/** 拓扑图（openapi `Topology`）。 */
export interface TopologyView {
  readonly nodes: readonly TopologyNodeView[];
  readonly edges: readonly TopologyEdgeView[];
}

/** 拓扑查询命令。 */
export interface GetTopologyCommand {
  /** 环境 id（`env_` 前缀）；不给表示**全部环境**。 */
  readonly environment?: string;
  /** 只保留这一类节点；不给表示全部。 */
  readonly node_type?: TopologyNodeType;
}

/** 取作用域内的部署集合，并按智能体聚合。 */
interface AgentAggregate {
  readonly label: string;
  readonly statuses: string[];
  readonly environments: string[];
  readonly versions: string[];
  readonly deploymentCount: number;
}

/** 拓扑用例。 */
export class GetTopologyUseCase {
  constructor(private readonly repository: TopologyRepository) {}

  /**
   * @throws PlatformError `10004 NOT_FOUND`（项目不存在——正常链路里鉴权会先拦下）。
   */
  async execute(command: GetTopologyCommand, ctx: RequestContext): Promise<TopologyView> {
    const projectId = ctx.project_id;
    const project = await this.repository.findProject(ctx, projectId);
    if (project === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "项目不存在", { project_id: projectId });
    }

    const environments = await this.repository.listEnvironments(
      ctx,
      projectId,
      command.environment,
    );
    const deployments = await this.repository.listDeployments(ctx, projectId, command.environment);
    const capabilities = await this.repository.listCapabilities(
      ctx,
      deployments.map((deployment) => deployment.version_id),
    );
    const dependencies = await this.repository.listDependencies(ctx, projectId);

    const nodes = new Map<string, TopologyNodeView>();
    const edges: TopologyEdgeView[] = [];

    // ---- 项目与环境 ----
    nodes.set(project.id, {
      id: project.id,
      type: "project",
      label: displayName(project.name, project.display_name),
    });
    for (const environment of environments) {
      nodes.set(environment.id, {
        id: environment.id,
        type: "environment",
        label: displayName(environment.name, environment.display_name),
      });
      edges.push({
        id: `deploys:project:${project.id}:env:${environment.id}`,
        source: project.id,
        target: environment.id,
        kind: "deploys",
      });
    }

    // ---- 智能体（作用域内有部署的）----
    const aggregates = new Map<string, AgentAggregate>();
    for (const deployment of deployments) {
      const aggregate = aggregates.get(deployment.agent_id);
      aggregates.set(
        deployment.agent_id,
        aggregate === undefined
          ? {
              label: displayName(deployment.agent_name, deployment.agent_display_name),
              statuses: [deployment.runtime_status],
              environments: [deployment.environment_id],
              versions: [deployment.version],
              deploymentCount: 1,
            }
          : {
              label: aggregate.label,
              statuses: [...aggregate.statuses, deployment.runtime_status],
              environments: [...aggregate.environments, deployment.environment_id],
              versions: [...aggregate.versions, deployment.version],
              deploymentCount: aggregate.deploymentCount + 1,
            },
      );
    }
    for (const [agentId, aggregate] of aggregates) {
      nodes.set(agentId, {
        id: agentId,
        type: "agent",
        label: aggregate.label,
        status: worstStatus(aggregate.statuses),
        metrics: {
          runtime_status: worstStatus(aggregate.statuses),
          environments: aggregate.environments,
          versions: aggregate.versions,
          deployment_count: aggregate.deploymentCount,
        },
      });
    }

    // ---- 部署边：环境 → 智能体 ----
    for (const deployment of deployments) {
      edges.push({
        id: `deploys:${deployment.deployment_id}`,
        source: deployment.environment_id,
        target: deployment.agent_id,
        kind: "deploys",
        label: deployment.version,
      });
    }

    // ---- 能力节点与部署边：智能体 → 能力 ----
    for (const capability of capabilities) {
      nodes.set(capability.id, {
        id: capability.id,
        type: "capability",
        label: capability.name,
        metrics: {
          supports_stream: capability.supports_stream,
          supports_async: capability.supports_async,
          dangerous: capability.dangerous,
        },
      });
    }
    const capabilitiesByVersion = new Map<string, TopologyCapabilityRow[]>();
    for (const capability of capabilities) {
      const bucket = capabilitiesByVersion.get(capability.agent_version_id);
      if (bucket === undefined) {
        capabilitiesByVersion.set(capability.agent_version_id, [capability]);
      } else {
        bucket.push(capability);
      }
    }
    for (const deployment of deployments) {
      for (const capability of capabilitiesByVersion.get(deployment.version_id) ?? []) {
        const edgeId = `deploys:${deployment.agent_id}:${capability.id}`;
        if (edges.some((edge) => edge.id === edgeId)) {
          continue;
        }
        edges.push({
          id: edgeId,
          source: deployment.agent_id,
          target: capability.id,
          kind: "deploys",
        });
      }
    }

    // ---- 依赖边：声明依赖（depends_on）+ 观测依赖（invokes）----
    const externalAgentIds = new Set<string>();
    for (const dependency of dependencies) {
      for (const agentId of [dependency.source_agent_id, dependency.target_agent_id]) {
        if (!nodes.has(agentId)) {
          externalAgentIds.add(agentId);
        }
      }
    }
    const externalAgents = await this.repository.listAgents(ctx, [...externalAgentIds]);
    for (const agent of externalAgents) {
      if (nodes.has(agent.id)) {
        continue;
      }
      nodes.set(agent.id, {
        id: agent.id,
        type: "dependency",
        label: displayName(agent.name, agent.display_name),
      });
    }
    for (const dependency of dependencies) {
      edges.push(toDependencyEdge(dependency));
    }

    // ---- 过滤 ----
    const filtered = applyNodeTypeFilter(nodes, edges, command.node_type);

    return { nodes: filtered.nodes, edges: filtered.edges };
  }
}

/**
 * 依赖行 → 拓扑边。
 *
 * `business_dep`（声明依赖）→ `depends_on`；`runtime_dep`（观测依赖）→ `invokes`。
 * 边 id 取依赖行的主键：同一行只会产生一条边，**不会**因为多版本部署而重复。
 */
function toDependencyEdge(dependency: TopologyDependencyRow): TopologyEdgeView {
  const kind: TopologyEdgeKind = dependency.kind === "business_dep" ? "depends_on" : "invokes";
  const label =
    dependency.source_capability !== null && dependency.source_capability !== undefined
      ? `${dependency.source_capability} → ${dependency.target_capability ?? "*"}`
      : undefined;
  return {
    id: `${kind}:${dependency.id}`,
    source: dependency.source_agent_id,
    target: dependency.target_agent_id,
    kind,
    label,
  };
}

/**
 * 按节点类型过滤，并**连带**去掉端点已被滤掉的边。
 *
 * 留下悬空的边会让前端在 `data.nodes` 里找不到 `source` / `target`，
 * 画布上就会出现指向空气的线。
 */
function applyNodeTypeFilter(
  nodes: Map<string, TopologyNodeView>,
  edges: readonly TopologyEdgeView[],
  nodeType: TopologyNodeType | undefined,
): { nodes: TopologyNodeView[]; edges: TopologyEdgeView[] } {
  if (nodeType === undefined) {
    return { nodes: [...nodes.values()], edges: [...edges] };
  }
  const kept = new Map<string, TopologyNodeView>();
  for (const node of nodes.values()) {
    if (node.type === nodeType) {
      kept.set(node.id, node);
    }
  }
  const edgesKept = edges.filter((edge) => kept.has(edge.source) && kept.has(edge.target));
  return { nodes: [...kept.values()], edges: edgesKept };
}

/** 取最坏的运行态；没有任何状态时返回 `unknown`。 */
function worstStatus(statuses: readonly string[]): string {
  let worst: string | undefined;
  let worstRank = Number.POSITIVE_INFINITY;
  for (const status of statuses) {
    const rank = RUNTIME_STATUS_SEVERITY.indexOf(status);
    if (rank === -1) {
      continue;
    }
    if (rank < worstRank) {
      worst = status;
      worstRank = rank;
    }
  }
  return worst ?? "unknown";
}

/** 显示名优先，回落到内部名（console-views §2.5 的全局唯一呈现）。 */
function displayName(name: string, display: string | null | undefined): string {
  return display === null || display === undefined || display === "" ? name : display;
}

/** 供测试断言用：把仓储行类型重新导出，避免测试直接 import 端口文件。 */
export type {
  TopologyAgentRow,
  TopologyCapabilityRow,
  TopologyDeploymentRow,
  TopologyEnvironmentRow,
  TopologyProjectRow,
};

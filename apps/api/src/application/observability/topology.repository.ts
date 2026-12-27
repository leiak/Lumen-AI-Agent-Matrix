/**
 * 拓扑图读模型的**端口**（`GET /v1/projects/{project_id}/topology`）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `getTopology`（节点 / 边闭集、
 *     `environment` 与 `node_type` 两个查询参数）；
 *   - `docs/adr/0003-postgresql-over-neo4j.md`（层级：项目 → 环境 → 智能体 → 能力 → 依赖）；
 *   - `docs/data/database-ddl.sql` 的 `projects` / `environments` / `agents` /
 *     `agent_versions` / `capabilities` / `agent_deployments` / `agent_dependencies`；
 *   - `docs/conflict-ledger.md` C-142（拓扑节点与边的语义裁决）。
 *
 * ## 为什么端口与用例分成两个文件
 *
 * 用例层只认**形状**，不认 SQL（ES-10 / ES-11 / ES-12）。
 * 把行结构（`TopologyDeploymentRow` …）也放在端口文件里，
 * 是为了让"数据库长什么样"这件事**只在一个地方**定义——
 * 基础设施层照着它映射，两边不会各写一份形状。
 *
 * ## 端口方法一律 `ctx` 在首参
 *
 * 租户边界**只**来自 `ctx`（C-10）：命令里没有 `project_id`，
 * 调用方无法指定"看别的项目的拓扑"。
 * 仓储方法的首参是 `ctx`（ES-92 的配套约束 `local/no-missing-request-context`）。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 拓扑节点类型（openapi `TopologyNode.type` 的闭集）。 */
export type TopologyNodeType = "project" | "environment" | "agent" | "capability" | "dependency";

/** 拓扑边类型（openapi `TopologyEdge.kind` 的闭集）。 */
export type TopologyEdgeKind = "deploys" | "invokes" | "depends_on";

/** `projects` 的一行。 */
export interface TopologyProjectRow {
  readonly id: string;
  readonly name: string;
  readonly display_name: string | null;
}

/** `environments` 的一行。 */
export interface TopologyEnvironmentRow {
  readonly id: string;
  readonly name: string;
  readonly display_name: string | null;
}

/**
 * `agent_deployments` 的一行（联 `agents` / `agent_versions`）。
 *
 * `runtime_status` 是**派生态**（DDL 注释：只读），
 * 它是智能体节点徽章的来源。
 */
export interface TopologyDeploymentRow {
  readonly deployment_id: string;
  readonly environment_id: string;
  readonly agent_id: string;
  readonly version_id: string;
  readonly version: string;
  readonly runtime_status: string;
  readonly agent_name: string;
  readonly agent_display_name: string | null;
}

/** `capabilities` 的一行。 */
export interface TopologyCapabilityRow {
  readonly id: string;
  readonly agent_version_id: string;
  readonly name: string;
  readonly supports_stream: boolean;
  readonly supports_async: boolean;
  readonly dangerous: boolean;
}

/**
 * `agent_dependencies` 的一行。
 *
 * `kind` 是 DDL 的闭集（`runtime_dep` / `business_dep`），
 * `source` 是来源（`manifest` / `observed`）——**两者都不与
 * openapi 的边类型同名**，映射见 C-142：
 * `business_dep → depends_on`（声明依赖）、`runtime_dep → invokes`（观测依赖）。
 */
export interface TopologyDependencyRow {
  readonly id: string;
  readonly source_agent_id: string;
  readonly source_capability: string | null;
  readonly target_agent_id: string;
  readonly target_capability: string | null;
  readonly kind: "runtime_dep" | "business_dep";
  readonly source: "manifest" | "observed";
}

/** `agents` 的一行（用于渲染不在作用域内的依赖端点）。 */
export interface TopologyAgentRow {
  readonly id: string;
  readonly name: string;
  readonly display_name: string | null;
}

/**
 * 拓扑读模型端口。
 *
 * 每个方法都**只读**，且都在 `tenantQuery` 事务里执行（ES-56）。
 */
export interface TopologyRepository {
  /** 取项目本体。查不到返回 `null`（由用例层决定如何回应）。 */
  findProject(ctx: RequestContext, projectId: string): Promise<TopologyProjectRow | null>;

  /** 列项目下的环境。`environmentId` 给了就只返回那一个。 */
  listEnvironments(
    ctx: RequestContext,
    projectId: string,
    environmentId?: string,
  ): Promise<readonly TopologyEnvironmentRow[]>;

  /** 列项目下的部署（联智能体与版本）。`environmentId` 给了就只返回那一个环境的。 */
  listDeployments(
    ctx: RequestContext,
    projectId: string,
    environmentId?: string,
  ): Promise<readonly TopologyDeploymentRow[]>;

  /** 按版本 id 批量取能力（能力挂在**版本**上，不挂在智能体上）。 */
  listCapabilities(
    ctx: RequestContext,
    versionIds: readonly string[],
  ): Promise<readonly TopologyCapabilityRow[]>;

  /** 列项目下的依赖边（期望态 + 观测态）。 */
  listDependencies(
    ctx: RequestContext,
    projectId: string,
  ): Promise<readonly TopologyDependencyRow[]>;

  /** 按 id 批量取智能体（渲染不在作用域内的依赖端点）。 */
  listAgents(
    ctx: RequestContext,
    agentIds: readonly string[],
  ): Promise<readonly TopologyAgentRow[]>;
}

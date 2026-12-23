/**
 * 智能体相关的端点与类型。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `AgentSummary` / `AgentDetail` /
 * `Capability` / `AgentVersion` / `AgentDependency`，
 * 以及 `docs/platform/console-views.md` §4（列表）/ §5（详情）。
 *
 * ## 可选字段为什么是 `?`
 *
 * 后端对"未定义的字段"是**整个键不出现**，而不是出现一个 `null`
 * （`apps/api/src/interface/agents/agent-catalog.controller.ts` 的
 * `toSummaryPayload` 明确如此）。契约里 openapi 也没给任何字段写
 * `nullable: true`。所以前端必须用"键是否存在"判断缺失，
 * **不能**用 `?? 默认值` —— 那会把"没有这个数据"和"数据是空"混成一谈
 * （CV-06）。
 */
import type { ApiClient } from "./client";
import type { Page } from "./page";

export type { Page } from "./page";

export type AgentType =
  "llm_agent" | "workflow_agent" | "api_agent" | "rpa_agent" | "human_agent" | "tool_agent";

export type AgentStatus = "active" | "archived" | "deleted";

export type RuntimeStatus = "online" | "degraded" | "offline" | "disabled" | "unknown";

export type VersionStatus = "active" | "deprecated" | "retired";

export type CredentialDirection = "inbound" | "outbound";

export type CredentialStatus = "active" | "revoked" | "expired";

export type DependencyKind = "runtime_dep" | "business_dep";

export type DependencySource = "manifest" | "observed";

export interface AgentSummary {
  readonly id: string;
  readonly name: string;
  readonly display_name?: string;
  readonly type: AgentType;
  readonly vendor?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly owner_team?: string;
  readonly latest_version?: string;
  readonly status?: AgentStatus;
  readonly runtime_status: RuntimeStatus;
  readonly deployment_id?: string;
  readonly version_id?: string;
  readonly environment_id?: string;
  readonly weight?: number;
  readonly qps?: number;
  readonly error_rate?: number;
  readonly p99_latency_ms?: number;
  readonly last_heartbeat_at?: string;
}

export interface Capability {
  readonly id?: string;
  readonly name: string;
  readonly description: string;
  readonly input_schema: Readonly<Record<string, unknown>>;
  readonly output_schema: Readonly<Record<string, unknown>>;
  readonly supports_stream: boolean;
  readonly supports_async: boolean;
  readonly dangerous?: boolean;
  readonly tags?: readonly string[];
}

export interface AgentVersion {
  readonly id: string;
  readonly agent_id: string;
  readonly version: string;
  readonly status: VersionStatus;
  readonly manifest_hash?: string;
  readonly changelog?: string;
  readonly deprecate_after?: string;
  readonly retire_after?: string;
  readonly created_at: string;
}

export interface AgentDependency {
  readonly source_agent_id?: string;
  readonly source_capability?: string;
  readonly target_agent_id?: string;
  readonly target_capability?: string;
  readonly kind: DependencyKind;
  readonly source: DependencySource;
}

export interface AgentEndpoints {
  readonly base_url?: string;
  readonly invoke_path?: string;
  readonly health_path?: string;
  readonly contract_mode?: "native" | "adapted";
  readonly adapter?: string;
}

export interface CredentialStatusSummary {
  readonly inbound_count?: number;
  readonly outbound_count?: number;
  readonly expiring_at?: string;
}

export interface AgentDetail extends AgentSummary {
  readonly capabilities?: readonly Capability[];
  readonly versions?: readonly AgentVersion[];
  readonly endpoints?: AgentEndpoints;
  readonly credential_status?: CredentialStatusSummary;
  readonly dependencies?: readonly AgentDependency[];
}

/** 统一的 offset 分页信封（console-views §2.1 的 `data` 层）见 `api/page.ts`。 */

export interface AgentListQuery {
  page?: number;
  page_size?: number;
  keyword?: string;
  status?: AgentStatus;
  runtime_status?: RuntimeStatus;
  environment?: string;
  type?: AgentType;
  tag?: string;
}

export interface AgentUpdate {
  display_name?: string;
  description?: string;
  tags?: string[];
  owner_team?: string;
  status?: "active" | "archived";
}

export interface DeploymentUpdate {
  weight?: number;
  display_name_override?: string;
  config?: Record<string, unknown>;
}

/**
 * 列出项目内已部署的智能体。
 *
 * **注意**：返回的是"**已部署到本项目**"的智能体，且**按部署分行**
 * （同一智能体在同一环境多版本时每条部署一行）——不是租户目录全量。
 */
export async function listAgents(
  client: ApiClient,
  projectId: string,
  query: AgentListQuery = {},
  signal?: AbortSignal,
): Promise<Page<AgentSummary>> {
  return client.request<Page<AgentSummary>>(`/v1/projects/${projectId}/agents`, {
    query: { ...query },
    signal,
  });
}

export async function getAgent(
  client: ApiClient,
  projectId: string,
  agentId: string,
  signal?: AbortSignal,
): Promise<AgentDetail> {
  return client.request<AgentDetail>(`/v1/projects/${projectId}/agents/${agentId}`, { signal });
}

export interface AgentMutationResult {
  readonly agent_id: string;
  readonly changed: boolean;
  readonly changed_fields?: readonly string[];
  readonly status?: AgentStatus;
}

export async function updateAgent(
  client: ApiClient,
  projectId: string,
  agentId: string,
  patch: AgentUpdate,
): Promise<AgentMutationResult> {
  return client.request<AgentMutationResult>(`/v1/projects/${projectId}/agents/${agentId}`, {
    method: "PATCH",
    body: patch,
  });
}

export async function deleteAgent(
  client: ApiClient,
  projectId: string,
  agentId: string,
): Promise<AgentMutationResult> {
  return client.request<AgentMutationResult>(`/v1/projects/${projectId}/agents/${agentId}`, {
    method: "DELETE",
  });
}

export interface DeploymentStateResult {
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly version_id?: string;
  readonly status: string;
  readonly changed: boolean;
}

/** 启用**一条部署**（不是整个智能体）。CV-42：启停是部署粒度的动作。 */
export async function enableDeployment(
  client: ApiClient,
  projectId: string,
  agentId: string,
  deploymentId: string,
): Promise<DeploymentStateResult> {
  return client.request<DeploymentStateResult>(
    `/v1/projects/${projectId}/agents/${agentId}/deployments/${deploymentId}/enable`,
    { method: "POST" },
  );
}

/** 禁用**一条部署**。 */
export async function disableDeployment(
  client: ApiClient,
  projectId: string,
  agentId: string,
  deploymentId: string,
): Promise<DeploymentStateResult> {
  return client.request<DeploymentStateResult>(
    `/v1/projects/${projectId}/agents/${agentId}/deployments/${deploymentId}/disable`,
    { method: "POST" },
  );
}

export interface AgentVisibilityResult {
  readonly agent_id: string;
  readonly offline: boolean;
  readonly changed: boolean;
  readonly affected_instances: number;
}

/**
 * 人工置离线 / 置在线。
 *
 * 写的是**观测证据**（实例的人工下线标记），**不改期望态**——
 * 与"启用/禁用部署"语义不同，UI 上必须是两枚不同的按钮（CV-42）。
 */
export async function setAgentOffline(
  client: ApiClient,
  projectId: string,
  agentId: string,
  offline: boolean,
): Promise<AgentVisibilityResult> {
  return client.request<AgentVisibilityResult>(
    `/v1/projects/${projectId}/agents/${agentId}/${offline ? "offline" : "online"}`,
    { method: "POST" },
  );
}

export interface DeploymentUpdateResult {
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly version_id?: string;
  readonly weight?: number;
  readonly display_name_override?: string;
  readonly changed_fields: readonly string[];
}

export async function updateDeployment(
  client: ApiClient,
  projectId: string,
  agentId: string,
  deploymentId: string,
  patch: DeploymentUpdate,
): Promise<DeploymentUpdateResult> {
  return client.request<DeploymentUpdateResult>(
    `/v1/projects/${projectId}/agents/${agentId}/deployments/${deploymentId}`,
    { method: "PATCH", body: patch },
  );
}

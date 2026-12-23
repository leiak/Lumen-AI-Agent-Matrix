/**
 * 版本端点。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `listVersions` / `getVersion` /
 * `deprecateVersion` / `createVersion`，`docs/platform/console-views.md` §5.3。
 *
 * 详情页的主端点已经带了 `versions[]`，但**列表端点是权威**（可分页、可单独取），
 * 所以版本 Tab 用列表端点渲染，写操作后重新拉列表（CV-10）。
 */
import type { ApiClient } from "./client";
import type { Page } from "./agents";

export type VersionStatus = "active" | "deprecated" | "retired";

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

export interface VersionDetail extends AgentVersion {
  readonly manifest: Record<string, unknown>;
  readonly capabilities: readonly {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
    readonly input_schema: Record<string, unknown>;
    readonly output_schema: Record<string, unknown>;
    readonly supports_stream: boolean;
    readonly supports_async: boolean;
    readonly dangerous: boolean;
    readonly tags: readonly string[];
  }[];
}

export interface DeprecateVersionResult {
  readonly version_id: string;
  readonly agent_id: string;
  readonly version: string;
  readonly status: VersionStatus;
  readonly changed: boolean;
}

export interface CreateVersionResult {
  readonly version_id: string;
  readonly agent_id: string;
  readonly version: string;
  readonly status: VersionStatus;
  readonly created: boolean;
}

export async function listVersions(
  client: ApiClient,
  projectId: string,
  agentId: string,
  query: { page?: number; page_size?: number } = {},
  signal?: AbortSignal,
): Promise<Page<AgentVersion>> {
  return client.request<Page<AgentVersion>>(
    `/v1/projects/${projectId}/agents/${agentId}/versions`,
    { query: { ...query }, signal },
  );
}

export async function getVersion(
  client: ApiClient,
  projectId: string,
  agentId: string,
  versionId: string,
  signal?: AbortSignal,
): Promise<VersionDetail> {
  return client.request<VersionDetail>(
    `/v1/projects/${projectId}/agents/${agentId}/versions/${versionId}`,
    { signal },
  );
}

/** 废弃版本。幂等：重复调用不会二次变更。 */
export async function deprecateVersion(
  client: ApiClient,
  projectId: string,
  agentId: string,
  versionId: string,
): Promise<DeprecateVersionResult> {
  return client.request<DeprecateVersionResult>(
    `/v1/projects/${projectId}/agents/${agentId}/versions/${versionId}/deprecate`,
    { method: "POST" },
  );
}

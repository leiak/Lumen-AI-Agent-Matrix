/**
 * 项目环境（V-11b）。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `Environment` schema 与
 * `listEnvironments` / `createEnvironment`。
 *
 * ## 环境同时有 **id** 与 **name**
 *
 * 规则 CV-38：**标识符与名称都要看得见**。
 * 拓扑的 `environment` 查询参数收的是**环境 id**（`env_` + 26 位 ULID），
 * 而用户在界面上认的是**环境名**——所以下拉里两样都给：
 * `显示名（env_xxx）`。
 */
import type { ApiClient } from "./client";
import type { Page } from "./page";

export interface Environment {
  readonly id: string;
  readonly project_id: string;
  readonly name: string;
  readonly display_name?: string;
  readonly is_default: boolean;
  readonly config?: Record<string, unknown>;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 环境写入体（openapi `EnvironmentCreate`）。 */
export interface EnvironmentCreate {
  readonly name: string;
  readonly display_name?: string;
  readonly is_default?: boolean;
}

/**
 * 列出项目环境。
 *
 * 契约的 `data` 只有 `items`，**没有**分页字段——所以这里返回裸数组，
 * 不套 `Page`（套一个 `page: 1` 的假分页元数据会让调用方以为能翻页）。
 */
export async function listEnvironments(
  client: ApiClient,
  projectId: string,
  signal?: AbortSignal,
): Promise<readonly Environment[]> {
  const page = await client.request<Partial<Page<Environment>>>(
    `/v1/projects/${projectId}/environments`,
    { signal },
  );
  return page.items ?? [];
}

/** 创建环境。 */
export async function createEnvironment(
  client: ApiClient,
  projectId: string,
  body: EnvironmentCreate,
): Promise<Environment> {
  return client.request<Environment>(`/v1/projects/${projectId}/environments`, {
    method: "POST",
    body,
  });
}

/** 更新环境。 */
export async function updateEnvironment(
  client: ApiClient,
  projectId: string,
  environmentId: string,
  body: Partial<EnvironmentCreate>,
): Promise<Environment> {
  return client.request<Environment>(`/v1/projects/${projectId}/environments/${environmentId}`, {
    method: "PATCH",
    body,
  });
}

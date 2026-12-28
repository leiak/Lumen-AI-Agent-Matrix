/**
 * 项目环境（V-11b）。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `Environment` schema 与
 * `listEnvironments` / `createEnvironment` / `updateEnvironment` /
 * `deleteEnvironment`。
 *
 * ## 环境同时有 **id** 与 **name**
 *
 * 规则 CV-38：**标识符与名称都要看得见**。
 * 拓扑的 `environment` 查询参数收的是**环境 id**（`env_` + 26 位 ULID），
 * 而用户在界面上认的是**环境名**——所以下拉里两样都给：
 * `显示名（env_xxx）`。
 *
 * ## 创建与更新的请求体**不一样**
 *
 * - `createEnvironment` 只收 `name` / `display_name` / `is_default`
 *   （契约 `EnvironmentCreate`，`additionalProperties: false`）；
 * - `updateEnvironment` 只收 `display_name` / `config`——**没有** `name`
 *   （环境名是 Manifest 里用的标识，改了会让既有部署对不上）。
 *
 * ## 删除是**物理删除**
 *
 * `environments` 表没有 `deleted_at`。仍有部署 / 调用记录 / 编排引用它时，
 * 服务端返回 `20012`（HTTP 409）并说明**被什么挡住**——控制台原样展示，
 * 不在前端复刻引用关系（CV-01）。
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
 * 环境更新体（openapi `updateEnvironment` 的内联 schema）。
 *
 * 只有 `display_name` 与 `config`——**没有** `name`：环境名是 Manifest 里
 * 使用的标识（规则 CV-38），改了会让既有部署对不上。
 */
export interface EnvironmentUpdate {
  readonly display_name?: string;
  /** 自由形状的环境配置。 */
  readonly config?: Record<string, unknown>;
}

/** 删除环境的结果。 */
export interface EnvironmentDeleteResult {
  readonly id: string;
  readonly project_id: string;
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
  body: EnvironmentUpdate,
): Promise<Environment> {
  return client.request<Environment>(`/v1/projects/${projectId}/environments/${environmentId}`, {
    method: "PATCH",
    body,
  });
}

/** 删除环境（**物理删除**；仍被引用时服务端返回 `20012`）。 */
export async function deleteEnvironment(
  client: ApiClient,
  projectId: string,
  environmentId: string,
): Promise<EnvironmentDeleteResult> {
  return client.request<EnvironmentDeleteResult>(
    `/v1/projects/${projectId}/environments/${environmentId}`,
    { method: "DELETE" },
  );
}

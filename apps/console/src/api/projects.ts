/**
 * 项目设置（V-11）。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `Project` / `ProjectUpdate` schema 与
 * `getProject` / `updateProject` 端点；`docs/platform/console-views.md` §12.5。
 *
 * ## 哪些字段可改，哪些不可改
 *
 * `ProjectUpdate` 的 `additionalProperties: false`——只允许 `display_name` /
 * `description` / `settings` 三个键。所以：
 *
 * - `name`（内部名）**不可改**：它是 DDL 里的标识，改了会让既有数据全部对不上；
 * - `owner_id`（OIDC `sub`）**不可改**：所有者只能经平台运营通道变更；
 * - `status` **不可改**：项目状态由软删除（`DELETE`）驱动，不是编辑出来的。
 *
 * 控制台因此只把三个可改字段做成输入框，其余**只读展示**。
 *
 * ## `settings` 是**自由形状**的
 *
 * 契约里 `settings` 是 `type: object`（没有 `properties`），所以它的键由数据决定。
 * 控制台给一个 JSON 编辑器，**不解析语义**（CV-01 / CV-08）。
 */
import type { ApiClient } from "./client";

/** 项目状态闭集（契约 `Project.status`）。 */
export const PROJECT_STATUSES = ["active", "archived", "deleted"] as const;

export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** 项目。 */
export interface Project {
  readonly id: string;
  /** 内部名——**不可改**。 */
  readonly name: string;
  readonly display_name?: string;
  readonly description?: string;
  /** OIDC `sub`——**不可改**。 */
  readonly owner_id: string;
  readonly status: ProjectStatus;
  /** 自由形状的项目配置（含 `rate_limits`）。 */
  readonly settings?: Record<string, unknown>;
  readonly created_at: string;
  readonly updated_at: string;
}

/**
 * 项目更新体（契约 `ProjectUpdate`）。
 *
 * `additionalProperties: false`——多传一个键后端直接拒（`10001`）。
 */
export interface ProjectUpdate {
  readonly display_name?: string;
  readonly description?: string;
  readonly settings?: Record<string, unknown>;
}

/** 读项目详情。 */
export async function getProject(
  client: ApiClient,
  projectId: string,
  signal?: AbortSignal,
): Promise<Project> {
  return client.request<Project>(`/v1/projects/${projectId}`, { signal });
}

/** 更新项目（PATCH 语义：只传要改的字段）。 */
export async function updateProject(
  client: ApiClient,
  projectId: string,
  body: ProjectUpdate,
): Promise<Project> {
  return client.request<Project>(`/v1/projects/${projectId}`, { method: "PATCH", body });
}

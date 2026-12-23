/**
 * 凭证端点。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `listCredentials` / `createCredential` /
 * `rotateCredential` / `revokeCredential`，
 * `docs/platform/console-views.md` §5.5（凭证 Tab）。
 *
 * ## 两条不可让步的规则
 *
 * - **CV-15**：明文**只在创建 / 轮换的响应里出现一次**。列表响应永远没有明文，
 *   控制台也**永不**把明文写进任何缓存（React Query 的 `gcTime` 到期即丢）。
 * - **CV-43**：新建凭证时必须让用户**选方向**——请求体的 `direction` 决定走哪条路径。
 *   入向分支**不提供** `secret_ref` 与 `header`（平台不接受，见 SC-29）。
 */
import type { ApiClient } from "./client";
import type { Page } from "./agents";

export type CredentialDirection = "inbound" | "outbound";

export type CredentialType = "api_key" | "oauth2" | "mtls";

export type CredentialStatus = "active" | "revoked" | "expired";

export interface Credential {
  readonly id: string;
  readonly agent_id: string;
  readonly direction: CredentialDirection;
  readonly type: CredentialType;
  /** 密钥前缀——**永远只显示前缀**，不显示明文（console-views §2.3）。 */
  readonly key_prefix: string;
  readonly status: CredentialStatus;
  readonly expires_at?: string;
  readonly last_used_at?: string;
  readonly created_at: string;
}

/** 创建 / 轮换的响应多带一次明文（仅此一次）。 */
export interface CredentialWithSecret extends Credential {
  readonly key?: string;
  /** 双活窗口截止时间——**只有入向轮换有**（SC-22）。 */
  readonly grace_until?: string;
}

export interface CredentialCreate {
  readonly direction: CredentialDirection;
  readonly type: CredentialType;
  /** 出向托管形态才需要（自持密钥的引用）。入向分支不传。 */
  readonly secret_ref?: string;
  /** 出向请求头名。入向分支不传。 */
  readonly header?: string;
  readonly expires_at?: string;
}

export interface CredentialRevokeResult {
  readonly credential_id: string;
  readonly status: string;
  readonly changed: boolean;
}

/**
 * 列出该智能体的凭证（**跨方向合并**）。
 *
 * 排序与分页是**全局**的，不是"各方向各排各的再拼"（console-views §5.5）。
 */
export async function listCredentials(
  client: ApiClient,
  projectId: string,
  agentId: string,
  query: { page?: number; page_size?: number } = {},
  signal?: AbortSignal,
): Promise<Page<Credential>> {
  return client.request<Page<Credential>>(
    `/v1/projects/${projectId}/agents/${agentId}/credentials`,
    { query: { ...query }, signal },
  );
}

export async function createCredential(
  client: ApiClient,
  projectId: string,
  agentId: string,
  body: CredentialCreate,
): Promise<CredentialWithSecret> {
  return client.request<CredentialWithSecret>(
    `/v1/projects/${projectId}/agents/${agentId}/credentials`,
    { method: "POST", body },
  );
}

export async function rotateCredential(
  client: ApiClient,
  projectId: string,
  agentId: string,
  credentialId: string,
): Promise<CredentialWithSecret> {
  return client.request<CredentialWithSecret>(
    `/v1/projects/${projectId}/agents/${agentId}/credentials/${credentialId}/rotate`,
    { method: "POST" },
  );
}

/** 吊销：**立即生效**，不等双活窗口（泄露应急路径）。 */
export async function revokeCredential(
  client: ApiClient,
  projectId: string,
  agentId: string,
  credentialId: string,
): Promise<CredentialRevokeResult> {
  return client.request<CredentialRevokeResult>(
    `/v1/projects/${projectId}/agents/${agentId}/credentials/${credentialId}`,
    { method: "DELETE" },
  );
}

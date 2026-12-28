/**
 * 自举凭证（V-13）。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `BootstrapCredential` /
 * `BootstrapCredentialCreate` schema 与 `listBootstrapCredentials` /
 * `createBootstrapCredential` / `revokeBootstrapCredential` 端点；
 * `docs/platform/console-views.md` §12.6。
 *
 * ## 这是**租户级**资源（规则 CV-45 / CV-46 / CV-47）
 *
 * - **作用面是租户**：凭证落库为 `type='bootstrap'` / `scope='tenant'`，
 *   路径里的 `project_id` 只决定**谁能看 / 谁能签发**与审计归属，
 *   **不收窄**这把 key 的作用面。所以列表**按租户返回**，
 *   控制台**不得**加一个"项目过滤"控件——同一租户下换到另一个项目，
 *   看到的就是同一份列表。
 * - **明文只出现一次**（AS-22）：落库的只有哈希与前缀，之后任何接口都拿不回明文。
 * - **吊销立即生效**（AS-31）：没有双活窗口、没有 `grace_until`，
 *   因此**没有**"轮换"按钮——重新签发一把新的才是唯一的换钥方式。
 * - **有效期由服务端定死**（AS-30）：请求体可以要**更早**的 `expires_at`，
 *   但不能延长；超限返回 `10001`，前端**不得**静默截断到上限。
 */
import type { ApiClient } from "./client";
import type { Page } from "./page";

/** 自举凭证状态闭集（契约 `BootstrapCredential.status`）。 */
export const BOOTSTRAP_CREDENTIAL_STATUSES = ["active", "revoked", "expired"] as const;

export type BootstrapCredentialStatus = (typeof BOOTSTRAP_CREDENTIAL_STATUSES)[number];

/** 自举凭证（**不含**任何密钥材料）。 */
export interface BootstrapCredential {
  readonly id: string;
  /** 恒为 `bootstrap`。 */
  readonly type: "bootstrap";
  /** 恒为 `tenant`。 */
  readonly scope: "tenant";
  readonly status: BootstrapCredentialStatus;
  /** 展示用前缀——**不参与反查**（反查走 HMAC）。 */
  readonly key_prefix: string;
  readonly expires_at?: string;
  readonly last_used_at?: string;
  readonly created_at: string;
}

/** 签发响应多带一次明文（**仅此一次**）。 */
export interface BootstrapCredentialWithSecret extends BootstrapCredential {
  readonly key: string;
}

/** 签发请求体（契约 `BootstrapCredentialCreate`）。 */
export interface BootstrapCredentialCreate {
  /** 只能比服务端上限**更早**。 */
  readonly expires_at?: string;
}

/** 吊销结果。 */
export interface BootstrapCredentialRevokeResult {
  readonly credential_id: string;
  readonly status: BootstrapCredentialStatus;
  /** true = 本次真的发生了状态变更；false = 幂等命中。 */
  readonly changed: boolean;
}

/** 列出自举凭证（**按租户**，offset 分页）。 */
export async function listBootstrapCredentials(
  client: ApiClient,
  projectId: string,
  query: { page?: number; page_size?: number } = {},
  signal?: AbortSignal,
): Promise<Page<BootstrapCredential>> {
  return client.request<Page<BootstrapCredential>>(
    `/v1/projects/${projectId}/bootstrap-credentials`,
    { query: { ...query }, signal },
  );
}

/** 签发一把自举凭证（明文**仅本次**返回）。 */
export async function createBootstrapCredential(
  client: ApiClient,
  projectId: string,
  body: BootstrapCredentialCreate = {},
): Promise<BootstrapCredentialWithSecret> {
  return client.request<BootstrapCredentialWithSecret>(
    `/v1/projects/${projectId}/bootstrap-credentials`,
    { method: "POST", body },
  );
}

/** 吊销（**立即生效**，不等双活窗口）。 */
export async function revokeBootstrapCredential(
  client: ApiClient,
  projectId: string,
  credentialId: string,
): Promise<BootstrapCredentialRevokeResult> {
  return client.request<BootstrapCredentialRevokeResult>(
    `/v1/projects/${projectId}/bootstrap-credentials/${credentialId}`,
    { method: "DELETE" },
  );
}

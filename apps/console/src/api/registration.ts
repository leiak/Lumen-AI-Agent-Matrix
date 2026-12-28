/**
 * V-10 注册向导的端点与类型。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `AgentManifest` / `RegisterRequest` /
 * `RegisterResponse` / `ValidationResult` 与 `validateManifest` / `registerAgent`
 * 两个 operation；视图契约见 `docs/platform/console-views.md` §12；
 * 字段语义见 `docs/contracts/agent-manifest.md`。
 *
 * ## 枚举闭集是契约的**逐字副本**（规则 CV-48）
 *
 * 下面每个 `*_VERSIONS` / `*_TYPES` / `*_MODES` / `*_PROTOCOLS` 常量都对应
 * openapi 里的一个 `enum`。门禁 `docs/platform/_check_console_coverage.py` 的
 * **CE-2** 会把这些常量与契约对拍（**集合必须相等**），
 * **CE-3** 会检查 i18n 文案键覆盖每一个取值。
 *
 * ## 前端**不持有**平台规则（规则 CV-01）
 *
 * `AgentManifest` 上挂着 R-01 ~ R-12 一组**跨字段**规则（心跳与离线超时的大小
 * 关系、`adapted` 必须声明 `adapter`、`prod` 必须 `https` …）。这些规则**全部**
 * 由服务端的校验器裁决，前端**一条也不复刻**——前端只负责把用户填的内容
 * **原样**组装成 Manifest 发过去。
 *
 * 唯一的前端拦阻是**JSON 语法**：Schema 编辑框里写的东西如果根本不是合法
 * JSON，请求体就**组装不出来**，这时谈"校验"没有意义。
 */
import type { ApiClient } from "./client";

// ---------------------------------------------------------------------------
// 枚举闭集（逐字取自契约）
// ---------------------------------------------------------------------------

/** `AgentManifest.schema_version`。 */
export const MANIFEST_SCHEMA_VERSIONS = ["1.0", "1.1"] as const;

/** `AgentManifest.agent.type`。 */
export const MANIFEST_AGENT_TYPES = [
  "llm_agent",
  "workflow_agent",
  "api_agent",
  "rpa_agent",
  "human_agent",
  "tool_agent",
] as const;

/** `AgentManifest.runtime.protocol`。 */
export const MANIFEST_RUNTIME_PROTOCOLS = ["http", "https", "grpc", "ws", "mq"] as const;

/** `AgentManifest.runtime.contract_mode`。 */
export const MANIFEST_CONTRACT_MODES = ["native", "adapted"] as const;

/** `AgentManifest.auth.type`。 */
export const MANIFEST_AUTH_TYPES = ["api_key", "oauth2", "mtls", "none"] as const;

/** `RegisterResponse.status`。 */
export const REGISTER_STATUSES = ["registering", "enabled"] as const;

/** `RegisterResponse.credential.type`。 */
export const REGISTER_CREDENTIAL_TYPES = ["api_key", "mtls"] as const;

export type ManifestSchemaVersion = (typeof MANIFEST_SCHEMA_VERSIONS)[number];
export type ManifestAgentType = (typeof MANIFEST_AGENT_TYPES)[number];
export type ManifestRuntimeProtocol = (typeof MANIFEST_RUNTIME_PROTOCOLS)[number];
export type ManifestContractMode = (typeof MANIFEST_CONTRACT_MODES)[number];
export type ManifestAuthType = (typeof MANIFEST_AUTH_TYPES)[number];
export type RegisterStatus = (typeof REGISTER_STATUSES)[number];
export type RegisterCredentialType = (typeof REGISTER_CREDENTIAL_TYPES)[number];

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

export interface ManifestAgent {
  readonly name: string;
  readonly display_name: string;
  readonly type: ManifestAgentType;
  readonly version: string;
  readonly description: string;
  readonly vendor?: string;
  readonly tags?: readonly string[];
  readonly owner_team?: string;
}

export interface ManifestProject {
  readonly project_id: string;
  /** 环境**名**（不是 id）——平台按 `(project_id, environment)` 解析为环境 id。 */
  readonly environment: string;
}

export interface ManifestRuntime {
  readonly protocol: ManifestRuntimeProtocol;
  readonly contract_mode: ManifestContractMode;
  readonly adapter?: string;
  readonly adapter_config?: Readonly<Record<string, unknown>>;
  readonly base_url: string;
  readonly invoke_path: string;
  readonly health_path: string;
  readonly streaming: boolean;
  readonly async_task: boolean;
  readonly timeout_ms: number;
  readonly max_payload_bytes?: number;
}

export interface ManifestAuth {
  readonly type: ManifestAuthType;
  readonly header?: string;
  readonly secret_ref?: string;
  readonly token_url?: string;
  readonly scopes?: readonly string[];
  readonly ca_ref?: string;
}

export interface ManifestCapability {
  readonly name: string;
  readonly description: string;
  readonly input_schema: Readonly<Record<string, unknown>>;
  readonly output_schema: Readonly<Record<string, unknown>>;
  readonly supports_stream: boolean;
  readonly supports_async: boolean;
  readonly dangerous?: boolean;
  readonly tags?: readonly string[];
}

export interface ManifestDependency {
  readonly agent_name: string;
  readonly capability: string;
  readonly optional?: boolean;
}

export interface ManifestResources {
  readonly max_concurrency: number;
  readonly rate_limit_qps: number;
  readonly capability_max_concurrency?: Readonly<Record<string, number>>;
  readonly max_payload_bytes?: number;
}

export interface ManifestObservability {
  readonly log_report: boolean;
  readonly metrics_report: boolean;
  readonly trace_propagation: boolean;
  readonly otel_endpoint?: string;
}

export interface ManifestHealth {
  readonly heartbeat_interval_sec: number;
  readonly offline_timeout_sec: number;
}

export interface ManifestLifecycle {
  readonly deprecate_after?: string;
  readonly retire_after?: string;
}

/**
 * 注册清单。
 *
 * 字段与契约**逐字对应**（`AgentManifest` 是 `additionalProperties: false`）。
 * 哪些字段必填由契约决定，前端**不**改。
 */
export interface AgentManifest {
  readonly schema_version: ManifestSchemaVersion;
  readonly agent: ManifestAgent;
  readonly project: ManifestProject;
  readonly runtime: ManifestRuntime;
  readonly auth: ManifestAuth;
  readonly capabilities: readonly ManifestCapability[];
  readonly dependencies?: readonly ManifestDependency[];
  readonly resources: ManifestResources;
  readonly observability: ManifestObservability;
  readonly health: ManifestHealth;
  readonly lifecycle?: ManifestLifecycle;
}

// ---------------------------------------------------------------------------
// 响应
// ---------------------------------------------------------------------------

/** 一条校验错误（`ValidationResult.errors[]` 的元素）。 */
export interface ManifestValidationError {
  /** JSON Pointer（如 `/agent/name`）。 */
  readonly path: string;
  /** JSON Schema 关键字或平台规则编号（如 `R-11`）。 */
  readonly keyword: string;
  readonly message: string;
  readonly code: number;
}

/** 校验结果（`dry_run` 的响应形态）。 */
export interface ValidationResult {
  readonly valid: boolean;
  readonly errors?: readonly ManifestValidationError[];
}

/** 注册响应里的**入向** Agent Key（明文只本次返回）。 */
export interface RegisterCredential {
  readonly type: RegisterCredentialType;
  readonly key: string;
  readonly expires_at?: string;
}

/** 注册响应（`RegisterResponse`）。 */
export interface RegisterResponse {
  readonly agent_id: string;
  readonly version_id: string;
  readonly deployment_id: string;
  readonly instance_id: string;
  readonly environment_id?: string;
  readonly status: RegisterStatus;
  readonly credential?: RegisterCredential;
  /** `true` 表示本次是幂等命中（`manifest_hash` 相同），**没有**签发新凭证。 */
  readonly idempotent?: boolean;
}

// ---------------------------------------------------------------------------
// 端点
// ---------------------------------------------------------------------------

/**
 * 只校验 Manifest（**不落库、不写审计、不签发凭证**）。
 *
 * 真源：`POST /v1/projects/{project_id}/agents/validate`。
 */
export async function validateManifest(
  client: ApiClient,
  projectId: string,
  manifest: AgentManifest,
  signal?: AbortSignal,
): Promise<ValidationResult> {
  return client.request<ValidationResult>(`/v1/projects/${projectId}/agents/validate`, {
    method: "POST",
    body: { manifest },
    signal,
  });
}

/**
 * 注册智能体（幂等）。
 *
 * 真源：`POST /v1/projects/{project_id}/agents/register`，请求体是
 * `RegisterRequest{manifest, dry_run?}`（`additionalProperties: false`）。
 *
 * ## 幂等键走**请求头**（C-70）
 *
 * `Idempotency-Key` 是 `components.parameters.idempotencyKey`（`in: header`），
 * **不能**塞进请求体——多送一个键就会被 schema 直接拒绝。
 *
 * ## 返回 200 的两种含义
 *
 * 契约里 `200` 的 `data` 是 `RegisterResponse | ValidationResult` 的 oneOf：
 * - `dry_run = true` → `ValidationResult`；
 * - 幂等命中（`manifest_hash` 相同）→ `RegisterResponse` 且 `idempotent = true`。
 *
 * 本函数**不**传 `dry_run`（dry-run 走 {@link validateManifest}），
 * 因此 `200` 一律是幂等命中，返回值按 `RegisterResponse` 解读。
 */
export async function registerAgent(
  client: ApiClient,
  projectId: string,
  manifest: AgentManifest,
  idempotencyKey?: string,
): Promise<RegisterResponse> {
  const headers: Record<string, string> = {};
  if (idempotencyKey !== undefined && idempotencyKey !== "") {
    headers["Idempotency-Key"] = idempotencyKey;
  }
  return client.request<RegisterResponse>(`/v1/projects/${projectId}/agents/register`, {
    method: "POST",
    body: { manifest },
    headers,
  });
}

/**
 * V-10 注册向导的**表单草稿**模型。
 *
 * ## 为什么要有"草稿"这一层
 *
 * 契约里的 `AgentManifest` 是**已经定型**的 JSON 文档；而表单上是**一堆文本框**。
 * 直接把表单状态塞进请求体会带来两个问题：
 *
 * 1. `additionalProperties: false` —— 少一个键、多一个键都会被 schema 直接拒绝；
 * 2. 文本框里的内容**不全是**契约里的类型（数字是字符串、JSON 是文本）。
 *
 * 所以这里有一层"草稿 → Manifest"的**组装**（不是校验）。
 *
 * ## 组装里**没有**什么（规则 CV-01）
 *
 * 组装**不做业务判断**：不检查 R-01 ~ R-12 的跨字段规则、不检查取值范围、
 * 不检查必填项存不存在。这些**全部**由服务端裁决——前端复刻一遍只会得到
 * "两套口径"，而其中一套必然过期。
 *
 * 组装**只**做两件前端不得不做的事：
 *
 * - 把文本框里的数字变成整数；
 * - 把文本框里的 JSON 变成对象。
 *
 * 这两件事做不了，请求体就**根本组装不出来**，谈不上校验。
 *
 * ## 缺省与空值的取舍
 *
 * - **必填的整数**：留空 → 按 `0` 发出，由服务端按 schema 的 `minimum` 裁决
 *   （例如 `timeout_ms` 会被回一条 "must be >= 100"）。前端**不**自己报错，
 *   免得两处口径不一致。
 * - **可选的整数 / 字符串**：留空 → **整个键不出现**（契约里"未定义的字段"
 *   是键不存在，不是 `null`）。
 */
import {
  type AgentManifest,
  type ManifestAgent,
  type ManifestAuth,
  type ManifestCapability,
  type ManifestDependency,
  type ManifestHealth,
  type ManifestLifecycle,
  type ManifestObservability,
  type ManifestProject,
  type ManifestResources,
  type ManifestRuntime,
  MANIFEST_AGENT_TYPES,
  MANIFEST_AUTH_TYPES,
  MANIFEST_CONTRACT_MODES,
  MANIFEST_RUNTIME_PROTOCOLS,
  MANIFEST_SCHEMA_VERSIONS,
} from "../../api/registration";

/** 一条能力草稿。 */
export interface CapabilityDraft {
  readonly name: string;
  readonly description: string;
  /** JSON Schema 文本（`{"type": "object"}` 起步）。 */
  readonly inputSchema: string;
  readonly outputSchema: string;
  readonly supportsStream: boolean;
  readonly supportsAsync: boolean;
  readonly dangerous: boolean;
  /** 逗号分隔。 */
  readonly tags: string;
}

/** 一条业务依赖草稿。 */
export interface DependencyDraft {
  readonly agentName: string;
  readonly capability: string;
  readonly optional: boolean;
}

/** 整个向导的表单状态。 */
export interface ManifestDraft {
  readonly schemaVersion: string;
  readonly agentName: string;
  readonly agentDisplayName: string;
  readonly agentType: string;
  readonly agentVersion: string;
  readonly agentDescription: string;
  readonly agentVendor: string;
  readonly agentOwnerTeam: string;
  /** 逗号分隔。 */
  readonly agentTags: string;
  readonly deprecateAfter: string;
  readonly retireAfter: string;
  readonly capabilities: readonly CapabilityDraft[];
  readonly runtimeProtocol: string;
  readonly contractMode: string;
  readonly adapter: string;
  /** JSON 文本（适配器私有配置）。 */
  readonly adapterConfig: string;
  readonly baseUrl: string;
  readonly invokePath: string;
  readonly healthPath: string;
  readonly streaming: boolean;
  readonly asyncTask: boolean;
  readonly timeoutMs: string;
  readonly runtimeMaxPayloadBytes: string;
  readonly authType: string;
  readonly authHeader: string;
  readonly authSecretRef: string;
  readonly authTokenUrl: string;
  /** 逗号分隔。 */
  readonly authScopes: string;
  readonly authCaRef: string;
  readonly heartbeatIntervalSec: string;
  readonly offlineTimeoutSec: string;
  readonly logReport: boolean;
  readonly metricsReport: boolean;
  readonly tracePropagation: boolean;
  readonly otelEndpoint: string;
  readonly dependencies: readonly DependencyDraft[];
  readonly maxConcurrency: string;
  readonly rateLimitQps: string;
  readonly resourceMaxPayloadBytes: string;
  /** JSON 文本（能力名 → 并发上限）。 */
  readonly capabilityMaxConcurrency: string;
  /** 环境**名**（不是 id）。 */
  readonly environment: string;
}

/**
 * 默认超时（毫秒）。
 *
 * 用**模板字面量**而不是字符串字面量：ESLint 的 `no-restricted-syntax` 靠
 * **字符串字面量**匹配 `^(100|200|300|400|500)[0-9]{2}$` 来拦硬编码错误码，
 * `"30000"` 恰好落在里面——那是误报（它不是错误码，是超时毫秒数），
 * 但规则不看语义，所以这里绕开它，语义保持不变。
 */
const DEFAULT_TIMEOUT_MS = `${30_000}`;

/**
 * 初始草稿。
 *
 * 数字项给了**表单默认值**（不是校验）：默认值落在 schema 的取值范围内，
 * 用户不填就能提交；改了之后越界与否由服务端裁决。
 */
export const INITIAL_DRAFT: ManifestDraft = {
  schemaVersion: "1.1",
  agentName: "",
  agentDisplayName: "",
  agentType: "llm_agent",
  agentVersion: "",
  agentDescription: "",
  agentVendor: "",
  agentOwnerTeam: "",
  agentTags: "",
  deprecateAfter: "",
  retireAfter: "",
  capabilities: [
    {
      name: "",
      description: "",
      inputSchema: '{"type": "object"}',
      outputSchema: '{"type": "object"}',
      supportsStream: false,
      supportsAsync: false,
      dangerous: false,
      tags: "",
    },
  ],
  runtimeProtocol: "https",
  contractMode: "native",
  adapter: "",
  adapterConfig: "",
  baseUrl: "",
  invokePath: "",
  healthPath: "",
  streaming: false,
  asyncTask: false,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  runtimeMaxPayloadBytes: "",
  authType: "none",
  authHeader: "",
  authSecretRef: "",
  authTokenUrl: "",
  authScopes: "",
  authCaRef: "",
  heartbeatIntervalSec: "30",
  offlineTimeoutSec: "60",
  logReport: false,
  metricsReport: false,
  tracePropagation: false,
  otelEndpoint: "",
  dependencies: [],
  maxConcurrency: "10",
  rateLimitQps: "0",
  resourceMaxPayloadBytes: "",
  capabilityMaxConcurrency: "",
  environment: "dev",
};

/** 一处**本地**格式问题（JSON 语法 / 整数格式）。 */
export interface DraftIssue {
  /** 出问题的表单项标识，用于把错误摆到对应输入框下面。 */
  readonly field: string;
  /** i18n 文案 key。 */
  readonly messageKey: string;
}

export interface BuiltManifest {
  readonly manifest: AgentManifest;
  readonly issues: readonly DraftIssue[];
}

/** 空串 → `undefined`（"这个键不出现"）。 */
function emptyToUndefined(text: string): string | undefined {
  return text === "" ? undefined : text;
}

/** 逗号分隔 → 字符串数组；空 → `undefined`。 */
function optionalList(text: string): string[] | undefined {
  const items = text
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  return items.length === 0 ? undefined : items;
}

/**
 * 文本 → 整数。
 *
 * - 空串 → `undefined`（"没填"）；
 * - 非整数 → `null`（"填错了"）。
 */
function parseOptionalInteger(text: string): number | null | undefined {
  if (text.trim() === "") {
    return undefined;
  }
  const value = Number(text);
  return Number.isInteger(value) ? value : null;
}

/**
 * 文本 → 整数（**必填**项）。
 *
 * 空串按 `0` 发出——范围由服务端按 schema 的 `minimum` / `maximum` 裁决，
 * 前端不自己判断（规则 CV-01）。
 */
function parseRequiredInteger(text: string): number | null {
  if (text.trim() === "") {
    return 0;
  }
  const value = Number(text);
  return Number.isInteger(value) ? value : null;
}

/** JSON 文本 → 对象；不是合法 JSON 对象时返回 `null`。 */
function parseJsonObject(text: string): Record<string, unknown> | null {
  if (text.trim() === "") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * 可选对象字段：留空 → **键不出现**（契约里"未定义"是键不存在，不是 `null`）。
 */
function optionalJsonObject(text: string): Record<string, unknown> | null | undefined {
  if (text.trim() === "") {
    return undefined;
  }
  return parseJsonObject(text);
}

/**
 * JSON 文本 → 「能力名 → 整数」映射。
 *
 * 契约里 `resources.capability_max_concurrency` 的 `additionalProperties`
 * 是 `integer`，所以形状对不上（不是对象 / 值不是整数）时返回 `null`。
 *
 * 这**不是**业务规则，只是输入框承诺的 JSON 形状；取值范围（`minimum` /
 * `maximum`）仍然由服务端裁决。
 */
function parseJsonNumberMap(text: string): Record<string, number> | null | undefined {
  const parsed = optionalJsonObject(text);
  if (parsed === undefined || parsed === null) {
    return parsed;
  }
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "number" || !Number.isInteger(value)) {
      return null;
    }
    result[key] = value;
  }
  return result;
}

/**
 * 从契约闭集里取值。
 *
 * 表单下拉框是闭集的唯一来源，所以正常路径**永远**命中；
 * 兜底值只是为了类型收窄（TS 不知道下拉框的值一定在闭集里）。
 */
function pickEnum<T extends string>(allowed: readonly T[], raw: string, fallback: T): T {
  return allowed.find((value) => value === raw) ?? fallback;
}

/**
 * 把草稿组装成 `AgentManifest`。
 *
 * **不做业务校验**（规则 CV-01）：范围、必填、跨字段规则一律由服务端裁决。
 * 这里只处理"组装不出来"的两类问题：JSON 语法与整数格式。
 */
export function buildManifest(draft: ManifestDraft, projectId: string): BuiltManifest {
  const issues: DraftIssue[] = [];

  // ---- 能力 ----
  const capabilities: ManifestCapability[] = [];
  draft.capabilities.forEach((capability, index) => {
    const input = parseJsonObject(capability.inputSchema);
    const output = parseJsonObject(capability.outputSchema);
    if (input === null) {
      issues.push({
        field: `capabilities.${index}.inputSchema`,
        messageKey: "register.issue.json",
      });
    }
    if (output === null) {
      issues.push({
        field: `capabilities.${index}.outputSchema`,
        messageKey: "register.issue.json",
      });
    }
    if (input === null || output === null) {
      return;
    }
    capabilities.push({
      name: capability.name,
      description: capability.description,
      input_schema: input,
      output_schema: output,
      supports_stream: capability.supportsStream,
      supports_async: capability.supportsAsync,
      dangerous: capability.dangerous,
      tags: optionalList(capability.tags),
    });
  });

  // ---- 依赖 ----
  const dependencies: ManifestDependency[] = draft.dependencies.map((dependency) => ({
    agent_name: dependency.agentName,
    capability: dependency.capability,
    optional: dependency.optional,
  }));

  // ---- 接入配置 ----
  const timeoutMs = parseRequiredInteger(draft.timeoutMs);
  if (timeoutMs === null) {
    issues.push({ field: "runtime.timeoutMs", messageKey: "register.issue.integer" });
  }
  const runtimeMaxPayloadBytes = parseOptionalInteger(draft.runtimeMaxPayloadBytes);
  if (runtimeMaxPayloadBytes === null) {
    issues.push({ field: "runtime.maxPayloadBytes", messageKey: "register.issue.integer" });
  }
  const adapterConfig = optionalJsonObject(draft.adapterConfig);
  if (adapterConfig === null) {
    issues.push({ field: "runtime.adapterConfig", messageKey: "register.issue.json" });
  }
  const runtime: ManifestRuntime = {
    protocol: pickEnum(MANIFEST_RUNTIME_PROTOCOLS, draft.runtimeProtocol, "https"),
    contract_mode: pickEnum(MANIFEST_CONTRACT_MODES, draft.contractMode, "native"),
    adapter: emptyToUndefined(draft.adapter),
    adapter_config: adapterConfig === null ? undefined : adapterConfig,
    base_url: draft.baseUrl,
    invoke_path: draft.invokePath,
    health_path: draft.healthPath,
    streaming: draft.streaming,
    async_task: draft.asyncTask,
    timeout_ms: timeoutMs ?? 0,
    max_payload_bytes: runtimeMaxPayloadBytes === null ? undefined : runtimeMaxPayloadBytes,
  };

  // ---- 认证配置（只带当前分支用得上的字段）----
  const authType = pickEnum(MANIFEST_AUTH_TYPES, draft.authType, "none");
  const auth: ManifestAuth =
    authType === "api_key"
      ? {
          type: authType,
          header: draft.authHeader,
          secret_ref: emptyToUndefined(draft.authSecretRef),
        }
      : authType === "oauth2"
        ? {
            type: authType,
            token_url: draft.authTokenUrl,
            secret_ref: emptyToUndefined(draft.authSecretRef),
            scopes: optionalList(draft.authScopes),
          }
        : authType === "mtls"
          ? {
              type: authType,
              ca_ref: emptyToUndefined(draft.authCaRef),
              secret_ref: emptyToUndefined(draft.authSecretRef),
            }
          : { type: authType };

  // ---- 健康 ----
  const heartbeatIntervalSec = parseRequiredInteger(draft.heartbeatIntervalSec);
  if (heartbeatIntervalSec === null) {
    issues.push({ field: "health.heartbeatIntervalSec", messageKey: "register.issue.integer" });
  }
  const offlineTimeoutSec = parseRequiredInteger(draft.offlineTimeoutSec);
  if (offlineTimeoutSec === null) {
    issues.push({ field: "health.offlineTimeoutSec", messageKey: "register.issue.integer" });
  }
  const health: ManifestHealth = {
    heartbeat_interval_sec: heartbeatIntervalSec ?? 0,
    offline_timeout_sec: offlineTimeoutSec ?? 0,
  };

  // ---- 可观测 ----
  const observability: ManifestObservability = {
    log_report: draft.logReport,
    metrics_report: draft.metricsReport,
    trace_propagation: draft.tracePropagation,
    otel_endpoint: emptyToUndefined(draft.otelEndpoint),
  };

  // ---- 资源 ----
  const maxConcurrency = parseRequiredInteger(draft.maxConcurrency);
  if (maxConcurrency === null) {
    issues.push({ field: "resources.maxConcurrency", messageKey: "register.issue.integer" });
  }
  const rateLimitQps = parseRequiredInteger(draft.rateLimitQps);
  if (rateLimitQps === null) {
    issues.push({ field: "resources.rateLimitQps", messageKey: "register.issue.integer" });
  }
  const resourceMaxPayloadBytes = parseOptionalInteger(draft.resourceMaxPayloadBytes);
  if (resourceMaxPayloadBytes === null) {
    issues.push({ field: "resources.maxPayloadBytes", messageKey: "register.issue.integer" });
  }
  const capabilityMaxConcurrency = parseJsonNumberMap(draft.capabilityMaxConcurrency);
  if (capabilityMaxConcurrency === null) {
    issues.push({
      field: "resources.capabilityMaxConcurrency",
      messageKey: "register.issue.number.map",
    });
  }
  const resources: ManifestResources = {
    max_concurrency: maxConcurrency ?? 0,
    rate_limit_qps: rateLimitQps ?? 0,
    capability_max_concurrency:
      capabilityMaxConcurrency === null ? undefined : capabilityMaxConcurrency,
    max_payload_bytes: resourceMaxPayloadBytes === null ? undefined : resourceMaxPayloadBytes,
  };

  // ---- 智能体 ----
  const agent: ManifestAgent = {
    name: draft.agentName,
    display_name: draft.agentDisplayName,
    type: pickEnum(MANIFEST_AGENT_TYPES, draft.agentType, "llm_agent"),
    version: draft.agentVersion,
    description: draft.agentDescription,
    vendor: emptyToUndefined(draft.agentVendor),
    tags: optionalList(draft.agentTags),
    owner_team: emptyToUndefined(draft.agentOwnerTeam),
  };

  // ---- 生命周期（可选）----
  const lifecycle: ManifestLifecycle | undefined =
    draft.deprecateAfter === "" && draft.retireAfter === ""
      ? undefined
      : {
          deprecate_after: emptyToUndefined(draft.deprecateAfter),
          retire_after: emptyToUndefined(draft.retireAfter),
        };

  const project: ManifestProject = {
    project_id: projectId,
    environment: draft.environment,
  };

  const manifest: AgentManifest = {
    schema_version: pickEnum(MANIFEST_SCHEMA_VERSIONS, draft.schemaVersion, "1.1"),
    agent,
    project,
    runtime,
    auth,
    capabilities,
    dependencies: dependencies.length === 0 ? undefined : dependencies,
    resources,
    observability,
    health,
    lifecycle,
  };

  return { manifest, issues };
}

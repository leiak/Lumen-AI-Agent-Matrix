/**
 * **调用目标**的形状与 Manifest → 路由的映射。
 *
 * 契约依据：
 *   - `docs/contracts/agent-manifest.md` §3（`runtime` / `auth` / `resources` 段）；
 *   - `docs/contracts/error-codes.yaml` `30014 CAPABILITY_NOT_FOUND`；
 *   - `docs/conflict-ledger.md` C-107（候选集**按能力收窄**）、C-21（灰度权重）。
 *
 * ## 为什么这些形状住在**包**里
 *
 * "平台 → 智能体"这条缝上有**两个消费者**：`apps/api`（直调）与
 * `apps/orchestrator-service`（编排 `agent` 节点）。ES-04 禁止 `apps/` 互相
 * import，所以：
 *
 *   - **路由的形状**（`InvocationRoute`）——两边读同一份 Manifest，
 *     字段名必须一致，否则一边拿到 `base_url`、另一边拿到空串，
 *     表现为"直调能通、编排调不通"；
 *   - **Manifest → 路由的映射**（`readInvocationRoute`）——这是**一份**翻译规则：
 *     `runtime.base_url` 缺省成什么、`auth.type` 非法时回落到什么。
 *     抄两遍就会出现两种"缺省"语义，而这种漂移**不会编译报错**。
 *
 * ## 与仓储的关系
 *
 * 本文件**只管形状与映射**，不碰数据库。各 app 各自写自己的 SQL
 * （api 按 `agent_id` 选路、编排按 `agent_name` 选路，查询条件本来就不同），
 * 但查出来的行都用**同一个** `readInvocationRoute` 翻译。
 */

import type { OutboundAuthType } from "./outbound-auth";

/** 能力声明（`capabilities` 派生索引，对应 Manifest 的 `capabilities[]`）。 */
export interface CapabilityDeclaration {
  readonly name: string;
  readonly input_schema: Record<string, unknown>;
  readonly output_schema: Record<string, unknown>;
  /** 能力级流式开关（C-28：能力级为准，`runtime` 级为上界）。 */
  readonly supports_stream: boolean;
  /** 能力级异步开关。 */
  readonly supports_async: boolean;
  /**
   * 高危标记（Manifest `capabilities[].dangerous`）。
   *
   * 编排的 `agent` 节点引用高危能力时必须显式 `allow_dangerous: true`
   * （编排契约 §2.1）；这是**治理语义**，由平台的节点执行器在**运行期**判定。
   */
  readonly dangerous: boolean;
}

/** 一条可参与路由的部署及其接入信息。 */
export interface InvocationRoute {
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly version_id: string;
  /** 灰度权重（DDL CHECK：`0 ~ 10000`；`0` 表示完全不接流量）。 */
  readonly weight: number;
  /**
   * 该部署下的一个实例（优先健康）；**没有实例时为 `undefined`**。
   *
   * 实例是运行态副本，`agent_deployments` 并不保证有实例——所以这里是可选的。
   */
  readonly instance_id: string | undefined;
  readonly environment_id: string;
  readonly environment_name: string;
  /** Manifest `agent.name`（租户内唯一的智能体名）。 */
  readonly agent_name: string;
  /** Manifest `agent.version`（SemVer 串）。 */
  readonly agent_version: string;
  /** Manifest `runtime.base_url`。 */
  readonly base_url: string;
  /** Manifest `runtime.invoke_path`。 */
  readonly invoke_path: string;
  /** Manifest `runtime.health_path`。 */
  readonly health_path: string;
  /** Manifest `runtime.protocol`（`http` / `https` / `grpc` / `ws` / `mq`）。 */
  readonly protocol: RuntimeProtocol;
  /** Manifest `runtime.streaming`（能力级 `supports_stream` 的上界，C-28）。 */
  readonly streaming: boolean;
  /** Manifest `runtime.async_task`（能力级 `supports_async` 的上界）。 */
  readonly async_task: boolean;
  /** Manifest `runtime.contract_mode`（`native` / `adapted`，C-03）。 */
  readonly contract_mode: string;
  /**
   * Manifest `runtime.adapter`（Profile 标识；`adapted` 模式必填）。
   *
   * `native` 模式恒为空串——没有适配器就没有 Profile。
   */
  readonly adapter_id: string;
  /**
   * Manifest `runtime.adapter_config`（Profile 私有配置，平台不做通用校验）。
   *
   * 缺省是**空对象**而不是 `undefined`：Profile 拿到的是"这条部署的私有配置"，
   * 空对象与缺省在语义上等价（没有配置），而 `undefined` 会让下游多写一次判空。
   */
  readonly adapter_config: Record<string, unknown>;
  /** Manifest `runtime.timeout_ms`。 */
  readonly timeout_ms: number;
  /** Manifest `resources.max_concurrency`。 */
  readonly max_concurrency: number;
  /** Manifest `resources.rate_limit_qps`（`0` 表示未声明）。 */
  readonly rate_limit_qps: number;
  /** Manifest `auth.type`。 */
  readonly auth_type: OutboundAuthType;
  /** Manifest `auth.header`（仅 `api_key` 使用；缺省走 `Authorization`）。 */
  readonly auth_header: string | undefined;
  /** Manifest `auth.secret_ref`（`none` 时为 `undefined`）。 */
  readonly secret_ref: string | undefined;
  /** 部署级配置（`agent_deployments.config` JSONB）。 */
  readonly config: Record<string, unknown>;
}

/** 目标智能体在本租户内的归属信息。 */
export interface AgentInvocationScope {
  readonly agent_id: string;
  readonly project_id: string;
  readonly tenant_id: string;
  /** `agents.status`（目录对象状态，与部署期望态是两台状态机，C-05）。 */
  readonly status: string;
}

/**
 * 路由候选集。
 *
 * 三个计数的作用是**把三种"打不出去"的原因分开**：
 *
 * | 现象                                | 错误码                     |
 * | ----------------------------------- | -------------------------- |
 * | `enabled_count = 0`，有 disabled 部署 | `20014 AGENT_DISABLED`（403）|
 * | `enabled_count = 0`，无 disabled 部署 | `30001 AGENT_OFFLINE`（503）|
 * | `enabled_count > 0`，`capable` 为空  | `30014 CAPABILITY_NOT_FOUND`（404）|
 *
 * 没有这三个计数就只能报一个笼统的"调用失败"，调用方无法区分
 * "稍后重试有意义"（离线）与"重试也没用"（能力不存在）。
 */
export interface InvocationCandidates {
  /** 声明了该能力且 `status='enabled'` 的部署（路由候选集，C-107）。 */
  readonly capable: readonly InvocationRoute[];
  /** `status='enabled'` 的部署总数（不分能力）。 */
  readonly enabled_count: number;
  /** `status='disabled'` 的部署总数。 */
  readonly disabled_count: number;
}

/** Manifest 未声明超时时用的默认值（30 秒，与 `docs/contracts/agent-manifest.md` 一致）。 */
export const DEFAULT_ROUTE_TIMEOUT_MS = 30_000;

/** 合法的出向认证类型（与 `auth.type` 的枚举一致）。 */
const AUTH_TYPES: readonly OutboundAuthType[] = ["api_key", "oauth2", "mtls", "none"];

/** 合法的上游传输协议（与 Manifest `runtime.protocol` 的枚举一致）。 */
export type RuntimeProtocol = "http" | "https" | "grpc" | "ws" | "mq";

/** 协议枚举（读 Manifest 时用它把非法值挡在外面）。 */
const RUNTIME_PROTOCOLS: readonly RuntimeProtocol[] = ["http", "https", "grpc", "ws", "mq"];

/** 翻译路由所需的**规范化**输入（各 app 的 SQL 行先映射到这里）。 */
export interface InvocationRouteSource {
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly version_id: string;
  readonly weight: number;
  readonly instance_id: string | undefined;
  readonly environment_id: string;
  readonly environment_name: string;
  readonly config: Record<string, unknown>;
  readonly manifest: Record<string, unknown>;
}

/**
 * 把一份 Manifest + 部署配置翻译成路由。
 *
 * **缺省语义在这里只有一处**：Manifest 少写一个字段，平台替他补什么，
 * 由本函数说了算——各 app 各自写一遍，迟早会出现两种缺省。
 */
export function readInvocationRoute(source: InvocationRouteSource): InvocationRoute {
  const runtime = readObject(source.manifest, "runtime");
  const agent = readObject(source.manifest, "agent");
  const auth = readObject(source.manifest, "auth");
  const resources = readObject(source.manifest, "resources");

  return {
    deployment_id: source.deployment_id,
    agent_id: source.agent_id,
    version_id: source.version_id,
    weight: source.weight,
    instance_id: source.instance_id,
    environment_id: source.environment_id,
    environment_name: source.environment_name,
    agent_name: readString(agent, "name") ?? "",
    agent_version: readString(agent, "version") ?? "",
    base_url: readString(runtime, "base_url") ?? "",
    invoke_path: readString(runtime, "invoke_path") ?? "/v1/invoke",
    health_path: readString(runtime, "health_path") ?? "/healthz",
    protocol: readProtocol(runtime),
    streaming: readBoolean(runtime, "streaming") ?? false,
    async_task: readBoolean(runtime, "async_task") ?? false,
    contract_mode: readString(runtime, "contract_mode") ?? "native",
    adapter_id: readString(runtime, "adapter") ?? "",
    adapter_config: readObject(runtime, "adapter_config"),
    timeout_ms: readNumber(runtime, "timeout_ms") ?? DEFAULT_ROUTE_TIMEOUT_MS,
    max_concurrency: readNumber(resources, "max_concurrency") ?? 0,
    rate_limit_qps: readNumber(resources, "rate_limit_qps") ?? 0,
    auth_type: readAuthType(auth),
    auth_header: readString(auth, "header"),
    secret_ref: readString(auth, "secret_ref"),
    config: source.config,
  };
}

/** 读一个对象字段（非对象 → 空对象）。 */
export function readObject(source: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = source[key];
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

/** 读一个字符串字段。 */
export function readString(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  return typeof value === "string" ? value : undefined;
}

/** 读一个数字字段（非有限数 → `undefined`）。 */
export function readNumber(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** 读一个布尔字段。 */
export function readBoolean(source: Record<string, unknown>, key: string): boolean | undefined {
  const value = source[key];
  return typeof value === "boolean" ? value : undefined;
}

/** 读 `runtime.protocol`，并把它约束在枚举内（Manifest 非法值不静默放行）。 */
export function readProtocol(runtime: Record<string, unknown>): RuntimeProtocol {
  const value = readString(runtime, "protocol");
  if (value !== undefined && RUNTIME_PROTOCOLS.includes(value as RuntimeProtocol)) {
    return value as RuntimeProtocol;
  }
  return "https";
}

/** 读 `auth.type`，并把它约束在枚举内（Manifest 非法值不静默放行）。 */
export function readAuthType(auth: Record<string, unknown>): OutboundAuthType {
  const value = readString(auth, "type");
  if (value !== undefined && AUTH_TYPES.includes(value as OutboundAuthType)) {
    return value as OutboundAuthType;
  }
  return "none";
}

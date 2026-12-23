/**
 * 调用链路的**读模型端口**（Port）：智能体 → 路由候选 → 能力声明 → 出向凭证。
 *
 * 分层依据（工程规范 ES-10 ~ ES-12）：
 *   - `application` 层只认端口，**不认** PostgreSQL / HTTP；
 *   - 端口的实现在 `infrastructure/runtime/`；
 *   - 端口方法首参一律是 `ctx: RequestContext`（C-10 租户边界强制点）。
 *
 * ## 为什么把"路由候选"和"能力声明"放进同一个端口
 *
 * 灰度路由选中的**版本**决定了这个能力是否存在——`capabilities` 是按
 * `agent_version_id` 建的派生索引（DDL `uq_capabilities_version_name`）。
 * 若先选路再查能力，灰度期间"新版本才有这个能力"会导致**随机**的
 * `30014 CAPABILITY_NOT_FOUND`。
 *
 * 所以路由候选集**按能力收窄**：只有其版本声明了该能力的 `enabled` 部署
 * 才进候选集（见 `docs/domain/state-machines.md` §6.1 与裁决 C-107）。
 * 此时"平台查不到声明"（`30014`）与"智能体明确拒绝"（`30003`）的分工
 * 才是干净的：前者 = 没有任何候选部署声明该能力，后者 = 智能体侧拒绝。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 能力声明（`capabilities` 派生索引，对应 Manifest 的 `capabilities[]`）。 */
export interface CapabilityDeclaration {
  readonly name: string;
  readonly input_schema: Record<string, unknown>;
  readonly output_schema: Record<string, unknown>;
  /** 能力级流式开关（C-28：能力级为准，`runtime` 级为上界）。 */
  readonly supports_stream: boolean;
  /** 能力级异步开关。 */
  readonly supports_async: boolean;
}

/** 出向认证类型（对应 Manifest `auth.type`，C-27）。 */
export type OutboundAuthType = "api_key" | "oauth2" | "mtls" | "none";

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
  /** Manifest `runtime.base_url`。 */
  readonly base_url: string;
  /** Manifest `runtime.invoke_path`。 */
  readonly invoke_path: string;
  /** Manifest `runtime.contract_mode`（`native` / `adapted`，C-03）。 */
  readonly contract_mode: string;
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

/** 调用链路的读模型端口。 */
export interface InvocationTargetRepository {
  /** 目标智能体（租户内）；不存在或不属于本租户返回 `null`。 */
  findAgentScope(ctx: RequestContext, agentId: string): Promise<AgentInvocationScope | null>;

  /**
   * 路由候选集。
   *
   * 实现必须只把 `status = 'enabled'` 的部署放进 `capable`（I-10），且**其版本
   * 声明了 `capability`**（C-107）。状态过滤与能力过滤都是**仓储层的 SQL 责任**，
   * 领域层不重复过滤。
   */
  listCandidates(
    ctx: RequestContext,
    agentId: string,
    capability: string,
  ): Promise<InvocationCandidates>;

  /** 按版本查能力声明；未声明返回 `null`。 */
  findCapability(
    ctx: RequestContext,
    versionId: string,
    capability: string,
  ): Promise<CapabilityDeclaration | null>;

  /**
   * 按**部署 ID**取一条路由（不走灰度选路）。
   *
   * 异步任务执行时用它锁定受理时选中的那条部署（C-109）：受理时选中的部署
   * 就是这次任务的目标，执行时**不得重新灰度**——否则同一次任务会在执行
   * 时被路由到另一个版本上。
   */
  findRoute(ctx: RequestContext, deploymentId: string): Promise<InvocationRoute | null>;
}

/** 计数口径。 */
export type CounterScopeKind = "project" | "agent";

/** 限流 / 配额计数端口。 */
export interface InvocationCounter {
  /**
   * 滑动窗口计数：把本次请求计入窗口，返回**计入之后**的窗口内计数
   * （§4.1 的 `INCR` 语义）。
   *
   * 领域判定用 `evaluateRateLimitCounted`（`counted > limit → 拒绝`），
   * 与本端口的 INCR 口径一一对应——不要把这个值当成"计入之前的计数"用。
   *
   * @param scope 计数键，**必须**含租户与作用域（RQ-11），
   *   形如 `project:prj_xxx:qps` / `agent:agt_xxx:qps`。
   */
  countInWindow(scope: string, windowSeconds: number, now: Date): Promise<number>;

  /** 读取水位（在途量）：并发 SSE 连接数 / 在途任务数 / 智能体在途调用数。 */
  readGauge(scope: string): Promise<number>;

  /** 水位 +1，返回加一后的值。 */
  incrementGauge(scope: string): Promise<number>;

  /** 水位 -1。 */
  decrementGauge(scope: string): Promise<void>;
}

/** 解析后的出向凭证（**明文只在内存里**）。 */
export interface OutboundAuth {
  readonly type: OutboundAuthType;
  /** 自定义请求头名（`api_key` 且 Manifest 声明了 `auth.header`）。 */
  readonly header_name: string | undefined;
  /** 凭证明文；`none` 类型为 `undefined`。**禁止**进日志 / 审计 / 错误详情。 */
  readonly secret: string | undefined;
}

/** 出向凭证解析端口（信封解封 + `secret_ref` 解析，SC-10 / C-15）。 */
export interface OutboundCredentialResolver {
  /**
   * 解析出向凭证。
   *
   * @returns `null` = 该智能体没有可用的出向凭证（调用方据此判定 `20003`）。
   */
  resolve(
    ctx: RequestContext,
    request: {
      readonly agent_id: string;
      readonly auth_type: OutboundAuthType;
      readonly secret_ref: string | undefined;
    },
  ): Promise<OutboundAuth | null>;
}

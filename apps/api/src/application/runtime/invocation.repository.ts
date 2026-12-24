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
 *
 * ## 哪些类型搬到了 `@agentvisor/agent-runtime`
 *
 * `OutboundAuth` / `OutboundAuthType` / `OutboundCredentialResolver`
 * （出向凭证那一侧）已经搬到 `@agentvisor/agent-runtime`——它们有两个消费者
 * （api 直调 + 编排 agent 节点），ES-04 禁止 `apps/` 互相 import，
 * 所以只能住在 `packages/`（ES-14 论证见工程规范 §2.2）。
 * 此时"平台查不到声明"（`30014`）与"智能体明确拒绝"（`30003`）的分工
 * 才是干净的：前者 = 没有任何候选部署声明该能力，后者 = 智能体侧拒绝。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/**
 * 调用目标的形状**住在 `@agentvisor/agent-runtime`**——
 * "平台 → 智能体"这条缝上有两个消费者（api 直调 + 编排 agent 节点），
 * ES-04 禁止 `apps/` 互相 import，所以形状与 Manifest → 路由的映射都必须下沉。
 *
 * 本文件继续**转出**这些类型，调用方（`agent-invocation.service.ts` 等）
 * 的 import 路径不必改——但**定义处只有一处**。
 */
import type {
  AgentInvocationScope,
  CapabilityDeclaration,
  InvocationCandidates,
  InvocationRoute,
} from "@agentvisor/agent-runtime";

export type { AgentInvocationScope, CapabilityDeclaration, InvocationCandidates, InvocationRoute };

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

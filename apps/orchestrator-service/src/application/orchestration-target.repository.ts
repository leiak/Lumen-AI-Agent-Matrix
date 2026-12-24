/**
 * 编排节点的**调用目标**持久化端口（Port）。
 *
 * 契约依据：
 *   - `docs/contracts/orchestration.md` §2.1（`agent` 节点按灰度权重路由到
 *     **当前环境**的 `enabled` 部署）、§2.7（`subflow` 引用另一份编排）；
 *   - `docs/conflict-ledger.md` C-21（灰度加权随机）、C-107（候选集按能力收窄）、
 *     C-112（路由作用域含环境）；
 *   - `docs/contracts/error-codes.yaml` `20013` / `20014` / `30001` / `30014`。
 *
 * ## 为什么编排要**另写**一份仓储端口，而不是复用 api 的
 *
 * ES-04 禁止 `apps/` 互相 import，所以形状只能各写一份——但**语义必须一致**，
 * 差的只是**查询条件**：
 *
 *   - api 直调按 `agent_id` 选路（URL 里带 `agent_id`）；
 *   - 编排按 `agent_name` 选路（DSL 里写的是 `agent_name`），而且**必须带
 *     `environment_id`**——编排跑在**哪个环境**由编排自己决定，
 *     不能沿用"项目默认环境"那套回落规则（否则编排会调到别的环境上去）。
 *
 * 查出来的行都用 `@agentvisor/agent-runtime` 的 `readInvocationRoute` 翻译，
 * 所以"Manifest 少写字段时平台替他补什么"只有一处定义。
 */

import type { RequestContext } from "@agentvisor/tenancy";
import type {
  AgentInvocationScope,
  CapabilityDeclaration,
  InvocationCandidates,
  InvocationRoute,
} from "@agentvisor/agent-runtime";

/** 一份子编排的定义（`subflow` 节点要加载的东西）。 */
export interface OrchestrationSubflowDefinition {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  /** 子编排的 DSL 快照。 */
  readonly dsl: unknown;
}

/** 编排节点的调用目标持久化端口。 */
export interface OrchestrationTargetRepository {
  /**
   * 按**名字**反查智能体。
   *
   * @param environmentId 只在该环境里找部署（编排的环境是显式的）。
   * @returns 找不到返回 `null`（调用方据此报 `20013`）。
   */
  findAgent(
    ctx: RequestContext,
    agentName: string,
    environmentId: string,
  ): Promise<AgentInvocationScope | null>;

  /**
   * 列出路由候选集。
   *
   * 只含该环境下 `status IN ('enabled','disabled')` 的部署；
   * `capable` 是**声明了该能力**的 `enabled` 部署（C-107）。
   */
  listCandidates(
    ctx: RequestContext,
    agentName: string,
    capability: string,
    environmentId: string,
  ): Promise<InvocationCandidates>;

  /** 取某个版本上的能力声明（含 `dangerous` 标记）。 */
  findCapability(
    ctx: RequestContext,
    versionId: string,
    capability: string,
  ): Promise<CapabilityDeclaration | null>;

  /**
   * 取**钉死**的部署（DSL 显式给了 `agent_id` / `version` 时走这里）。
   *
   * 钉死时**不走灰度**——调用方要的是"就是这一版"。
   */
  findPinnedDeployment(
    ctx: RequestContext,
    agentId: string,
    version: string | undefined,
    environmentId: string,
  ): Promise<InvocationRoute | null>;

  /**
   * 按**名字**找一份子编排。
   *
   * 契约 §2.7 的 `subflow.name` 只有名字，没有版本——因此这里取
   * **该环境下最近更新的一份**（`ORDER BY updated_at DESC, id DESC`），
   * 保证同一个名字在任何节点上解析到同一份。
   */
  findSubflow(
    ctx: RequestContext,
    name: string,
    environmentId: string,
  ): Promise<OrchestrationSubflowDefinition | null>;
}

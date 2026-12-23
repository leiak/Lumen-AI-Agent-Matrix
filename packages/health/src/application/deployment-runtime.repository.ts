/**
 * 部署级**派生态**的持久化端口（Port）。
 *
 * **契约依据**：`docs/domain/state-machines.md` §5（派生态 `runtime_status`）、
 * `docs/contracts/health-heartbeat.md` §8.1 / §8.2 / §8.3、
 * `docs/data/database-ddl.sql` 的 `agent_deployments.runtime_status` 缓存列、
 * `docs/conflict-ledger.md` 的 **C-91**。
 *
 * ## 为什么派生态需要**自己的**端口
 *
 * 观测态是**实例**级（`agent_instances.health_status`），派生态是**部署**级
 * （`agent_deployments.runtime_status`）。两者的粒度不同：
 * 一个部署可以挂多个实例，派生态由这些实例**聚合**而来（最差值优先）。
 *
 * 如果把"写 `runtime_status`"塞进实例仓储，端口形状就会同时承担两种粒度——
 * 于是"谁写的 `runtime_status`"这个问题在代码里没有答案。
 * 分成两个端口，粒度就是显式的。
 *
 * ## `runtime_status` 是**缓存列**
 *
 * 真源是 `agent_instances`（健康契约 §8.3）：缓存列只是给查询用的快路径，
 * **最终一致**。因此本端口**只**提供"读出当前缓存值"与"写缓存值"，
 * 派生本身在 `domain/runtime-status.ts` 里。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { DeploymentStatus } from "../domain/deployment-status";
import type { HealthStatus } from "../domain/health-evaluator";
import type { RuntimeStatus } from "../domain/runtime-status";

/** 部署级派生态的只读投影。 */
export interface DeploymentRuntimeRecord {
  /** 部署 id。 */
  readonly deployment_id: string;
  /** 部署所属的智能体。 */
  readonly agent_id: string;
  /** 部署的**期望态**（`agent_deployments.status`）——合成时它优先。 */
  readonly expected_status: DeploymentStatus;
  /** 当前缓存值（`agent_deployments.runtime_status`）——用于判断"结论变了没"。 */
  readonly runtime_status: string;
  /** 该部署下**全部**实例的观测态（`agent_instances.health_status`）。 */
  readonly instance_health_statuses: readonly HealthStatus[];
}

/** 部署级派生态的持久化端口。 */
export interface DeploymentRuntimeRepository {
  /**
   * 列出本租户的全部部署，连同它们名下实例的观测态。
   *
   * 没有实例的部署也要出现在列表里（观测态为空数组）——
   * 否则"刚注册、还没起来的部署"会永远停留在上一次的缓存值上。
   */
  listWithInstanceHealth(ctx: RequestContext): Promise<DeploymentRuntimeRecord[]>;

  /**
   * 写派生态缓存值。
   *
   * 实现必须带 `tenant_id` 与 `deployment_id` 条件（R-05）；
   * 跨租户命中 0 行时**静默过滤**（C-64）。
   */
  updateRuntimeStatus(
    ctx: RequestContext,
    deploymentId: string,
    runtimeStatus: RuntimeStatus,
  ): Promise<void>;
}

/**
 * 探测目标（Probe Target）的**读端口**（Port）。
 *
 * **契约依据**：`docs/contracts/health-heartbeat.md` §2.4（`probe` 来源：
 * 平台侧探测器调用 Adapter 的 `healthProbe(ctx)`，平台内部周期任务，**无对外公开接口**）、
 * §6（探测周期 `min(heartbeat_interval_sec, 60)` 秒、探测超时 3 秒、连续失败阈值 5 次）、
 * §5.1（期望态 `disabled` / `deleted` 时**停止探测**，I-8）、
 * `docs/data/database-ddl.sql` 的 `agent_instances` / `agent_deployments` /
 * `agent_versions` / `agent_health_evidence` 四张表、
 * `docs/conflict-ledger.md` 的 **C-49**（Manifest 是唯一真源）/
 * **C-08**（探测只写证据，不改观测态）/ **C-84**（人工下线标记）。
 *
 * ## 端口上暴露的"够用就好"的一组事实
 *
 * 探测需要回答四个问题，端口就把这四组事实一次读齐：
 *
 *   ① **探测谁**——实例 + 所属部署的**期望态** + 人工下线标记；
 *   ② **探测哪里**——Manifest 的 `runtime.base_url` + `runtime.health_path`
 *      （C-49：`agent_versions.manifest` 是唯一真源，实例上的 `runtime` 快照只是副本）；
 *   ③ **多久探一次**——Manifest 的 `health.heartbeat_interval_sec`（探测周期 = `min(它, 60)` 秒）；
 *   ④ **连续失败了几次**——最近一条 `source='probe'` 证据的 `consecutive_fail`
 *      （裁决规则 4 判的就是它：连续失败 ≥ 5 次把自报 `healthy` 拉低成 `unhealthy`）。
 *
 * ## 为什么"该不该探"留在用例层而不是 SQL 里
 *
 * 期望态 / 人工下线 / 到期与否都是**业务规则**，写进 SQL 就成了第二套真源
 * （ES-56 之外的"规则双写"）。所以仓储只负责**把事实读齐**，
 * 筛选全部在 `RunProbeCycleUseCase` 里——判定表在那里可以逐条穷举。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { DeploymentStatus } from "../domain/deployment-status";

/** 一个可探测目标的只读投影。 */
export interface ProbeTargetRecord {
  /** 运行实例 id。 */
  readonly instance_id: string;
  /** 智能体 id。 */
  readonly agent_id: string;
  /** 所属部署 id（实例未绑定部署时为空）。 */
  readonly deployment_id: string | undefined;
  /** 所属部署的**期望态**（`agent_deployments.status`）。 */
  readonly deployment_status: DeploymentStatus | null;
  /** 人工下线标记（**状态位**，不是证据行；C-84）。 */
  readonly manually_offlined: boolean;
  /** 探测地址（Manifest `runtime.base_url`；缺失时为空串）。 */
  readonly base_url: string;
  /** 探测路径（Manifest `runtime.health_path`；缺失时为空串）。 */
  readonly health_path: string;
  /** 心跳周期（Manifest `health.heartbeat_interval_sec`；缺失时为 `null`）。 */
  readonly heartbeat_interval_sec: number | null;
  /** 最近一次探测证据的**平台侧**时间（从未探测过时为 `null`）。 */
  readonly last_probe_at: Date | null;
  /** 截至最近一次探测的连续失败计数。 */
  readonly consecutive_fail: number;
}

/** 探测目标仓储端口。 */
export interface ProbeTargetRepository {
  /**
   * 列出本租户的探测候选（**含尚未到期**的——到期与否由用例判）。
   *
   * 实现必须带 `tenant_id` 条件（R-05 / ES-56）；
   * 跨租户时**静默过滤**（C-64），返回空列表而不是抛错。
   */
  listProbeTargets(ctx: RequestContext): Promise<ProbeTargetRecord[]>;
}

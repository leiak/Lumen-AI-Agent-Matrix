/**
 * 运行实例的**持久化端口**（Port）。
 *
 * **契约依据**：`docs/domain/state-machines.md` §3（观测态）§4.1（证据模型）
 * §4.4（判定表）、`docs/contracts/health-heartbeat.md` §2.5（人工下线标记）、
 * `docs/data/database-ddl.sql` 的 `agent_instances` 表、
 * `docs/conflict-ledger.md` 的 **C-08 / C-84**。
 *
 * ## 端口上刻意分开的两个写入
 *
 * | 方法                   | 谁能调                       | 写什么                     |
 * | ---------------------- | ---------------------------- | -------------------------- |
 * | `insert`（证据端口）   | 心跳 / 状态上报 / 探测       | **只**追加证据行           |
 * | `updateHealthStatus`   | **只有** Health Evaluator    | 观测态 `health_status`      |
 *
 * 人工下线写的是 `setManuallyOfflined`——**状态位**，不是观测态，也不是证据行（C-84）：
 * 证据是时间序列，下一条心跳就会盖掉它，"人工下线"必须活得比证据久。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { HealthStatus } from "../domain/health-evaluator";
import type { DeploymentStatus } from "../domain/deployment-status";

/** 运行实例的只读投影（`agent_instances` 的一行 + 两个 Manifest 时间参数）。 */
export interface AgentInstanceRecord {
  readonly instance_id: string;
  readonly tenant_id: string;
  readonly agent_id: string;
  readonly deployment_id: string | undefined;
  /**
   * 所属部署的**期望态**（`agent_deployments.status`）。
   *
   * 裁决器要靠它判断"该不该冻结"（I-8：`disabled` / `deleted` 时观测态恒为 `unknown`），
   * 所以它必须和实例一起被读出来；读不到（`null`）的实例不参与裁决。
   */
  readonly deployment_status: DeploymentStatus | null;
  /** 观测态（只有 Health Evaluator 能写）。 */
  readonly health_status: string;
  /** 人工下线标记（**状态位**，不是证据行）。 */
  readonly manually_offlined: boolean;
  /** 最近一次心跳的**平台侧**接收时间。 */
  readonly last_heartbeat_at: Date | null;
  /** 最近一次状态上报的**平台侧**接收时间。 */
  readonly last_status_report_at: Date | null;
  /** 所属部署声明的心跳周期（Manifest `health.heartbeat_interval_sec`）。 */
  readonly heartbeat_interval_sec: number | null;
  /** 所属部署声明的心跳超时窗口（Manifest `health.offline_timeout_sec`）。 */
  readonly offline_timeout_sec: number | null;
}

/** 运行实例的持久化端口。 */
export interface AgentInstanceRepository {
  /** 按实例 id 查实例。 */
  findByInstance(ctx: RequestContext, instanceId: string): Promise<AgentInstanceRecord | null>;

  /** 查某智能体名下的**全部**实例（人工下线按智能体粒度置位）。 */
  findByAgent(ctx: RequestContext, agentId: string): Promise<AgentInstanceRecord[]>;

  /**
   * 列出待裁决的实例（**本租户**内、期望态已知的实例）。
   *
   * 租户过滤必须在实现里带 `tenant_id`（R-05）；`deployment_status` 为 `null`
   * 的实例没有期望态，调用方应当跳过它们。
   */
  listEvaluableInstances(ctx: RequestContext): Promise<AgentInstanceRecord[]>;

  /** 刷新最近心跳时间戳（**不改**观测态）。 */
  touchHeartbeat(ctx: RequestContext, instanceId: string, at: Date): Promise<void>;

  /** 刷新最近状态上报时间戳（**不改**观测态）。 */
  touchStatusReport(ctx: RequestContext, instanceId: string, at: Date): Promise<void>;

  /**
   * 置位 / 清除某智能体名下**全部**实例的人工下线标记。
   *
   * 实现必须带 `tenant_id` 与 `agent_id` 条件（R-05）；
   * 跨租户命中 0 行时**静默过滤**（C-64），不报错也不跨租户写入。
   */
  setManuallyOfflined(ctx: RequestContext, agentId: string, offlined: boolean): Promise<void>;

  /**
   * 写观测态。
   *
   * **只有 Health Evaluator 能调这个方法**（CT-49 / I-9）：
   * 心跳、状态上报、探测三条路径都**不得**调用它。
   */
  updateHealthStatus(
    ctx: RequestContext,
    instanceId: string,
    healthStatus: HealthStatus,
  ): Promise<void>;
}

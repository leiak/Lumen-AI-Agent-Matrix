/**
 * 健康证据的**持久化端口**（Port）。
 *
 * **契约依据**：`docs/domain/state-machines.md` §4.1（证据模型）、
 * `docs/contracts/health-heartbeat.md` §2.2 / §2.3（证据表与字段口径）、
 * `docs/data/database-ddl.sql` 的 `agent_health_evidence` 表、
 * `docs/conflict-ledger.md` 的 **C-08 / C-84**。
 *
 * ## 端口存在的理由
 *
 * C-08 裁决把"三条健康路径**只写证据**、不改状态"立成铁律，
 * Health Evaluator 是**唯一**写 `agent_instances.health_status` 的地方。
 * 这条铁律如果只写在文档里，实现层随时可能破例——所以它必须体现在**端口的形状**上：
 *
 * - 本端口**只有** `insert`（写证据），**没有**任何写观测态的方法；
 * - 观测态的写入在 `AgentInstanceRepository.updateHealthStatus` 上，
 *   它与证据写入是**两个不同的端口**——用例层想同时写两者时，
 *   必须在代码里显式地写两行，而不是"顺手"一笔带过。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { EvidenceSource, ObservedStatus } from "../domain/health-evaluator";

/** 待写入的一条证据。 */
export interface NewHealthEvidence {
  /** 证据归属的智能体（与 `instance_id` 冗余一份，便于按智能体维度查询）。 */
  readonly agent_id: string;
  /** 证据归属的运行实例——裁决的最小粒度。 */
  readonly instance_id: string;
  /** 证据归属的部署（实例未绑定部署时为空）。 */
  readonly deployment_id: string | undefined;
  /** 证据来源。 */
  readonly source: EvidenceSource;
  /** 该证据**声称**的状态（**不含** `unknown`）。 */
  readonly observed_status: ObservedStatus;
  /** 智能体**自报**的产生时间（客户端时钟，仅作排障参考）。 */
  readonly observed_at: Date;
  /** 连续失败计数（探测路径使用，其余路径恒为 0）。 */
  readonly consecutive_fail: number;
  /** 结构化附加信息（`reason` / `metrics` / 上游状态 / 耗时）。 */
  readonly detail: Record<string, unknown> | undefined;
}

/** 证据的只读投影（裁决器的输入）。 */
export interface HealthEvidenceRecord {
  /** 证据来源。 */
  readonly source: EvidenceSource;
  /** 该证据声称的状态。 */
  readonly observed_status: ObservedStatus;
  /** 平台**收到 / 落库**的时间——新鲜度判定以本列为准。 */
  readonly created_at: Date;
  /** 智能体自报的产生时间。 */
  readonly observed_at: Date;
  /** 截至该条证据的连续失败计数。 */
  readonly consecutive_fail: number;
}

/**
 * 某实例的"每种来源最近一条"证据快照。
 *
 * 裁决器只关心**最近一条**：证据是时间序列，判定看的是当下。
 */
export interface HealthEvidenceSnapshot {
  readonly heartbeat: HealthEvidenceRecord | null;
  readonly status_report: HealthEvidenceRecord | null;
  readonly probe: HealthEvidenceRecord | null;
}

/** 健康证据的持久化端口。 */
export interface HealthEvidenceRepository {
  /**
   * 追加一条证据。
   *
   * 实现必须带 `tenant_id` 条件（R-05）；`observed_status` 的取值闭集由
   * DDL 的 CHECK 约束保证（**不含** `unknown`）。
   */
  insert(ctx: RequestContext, evidence: NewHealthEvidence): Promise<void>;

  /**
   * 取该实例每种来源的最近一条证据。
   *
   * 某来源没有任何证据时，对应字段为 `null`——"没有证据"是合法状态，
   * 不是错误。
   */
  findLatestPerSource(ctx: RequestContext, instanceId: string): Promise<HealthEvidenceSnapshot>;
}

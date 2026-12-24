/**
 * 编排的**领域类型**（纯 TypeScript，不含 NestJS / ORM / HTTP 客户端 —— ES-10）。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `orchestrations` / `orchestration_executions` 表；
 *   - `docs/contracts/openapi.yaml` 的 `Orchestration` / `OrchestrationExecution` schema；
 *   - `docs/contracts/orchestration.md` §7（执行态镜像字段）。
 */

/** 编排的**期望态**（DDL `orchestrations.status` 的 CHECK 约束）。 */
export const ORCHESTRATION_STATUSES = ["draft", "active", "disabled", "archived"] as const;

export type OrchestrationStatus = (typeof ORCHESTRATION_STATUSES)[number];

/** 编排执行的**状态**（DDL `orchestration_executions.status`）。 */
export const ORCHESTRATION_EXECUTION_STATUSES = [
  "running",
  "completed",
  "failed",
  "canceled",
  "timeout",
] as const;

export type OrchestrationExecutionStatus = (typeof ORCHESTRATION_EXECUTION_STATUSES)[number];

/** 执行态镜像里单个节点的**状态**（编排契约 §7）。 */
export const NODE_STATE_STATUSES = [
  "pending",
  "running",
  "succeeded",
  "failed",
  "skipped",
  "canceled",
] as const;

export type NodeStateStatus = (typeof NODE_STATE_STATUSES)[number];

/**
 * 执行态镜像里的**一个节点**（编排契约 §7）。
 *
 * ## 为什么执行态镜像**不冗余**存 DSL 版本
 *
 * ADR-0017 决策 8：DSL 版本是 `orchestrations.dsl.schema_version` 的事，
 * 执行态镜像**不重复**存一份——重复存就多一个可能与存档不一致的副本，
 * 而"这次执行用的是哪个 DSL 版本"可以沿 `orchestration_id` 回查得到。
 */
export interface NodeState {
  /** 节点 id（DSL 里的 `nodes[].id`）。 */
  readonly node_id: string;
  readonly status: NodeStateStatus;
  readonly started_at?: string;
  readonly finished_at?: string;
  /** 失败时的平台错误码（0 表示无错误）。 */
  readonly error_code?: number;
}

/** 编排的**业务版本**（与 `dsl.schema_version` 是两个独立版本号 —— ADR-0017 决策 6）。 */
export interface OrchestrationVersion {
  readonly major: number;
  readonly minor: number;
}

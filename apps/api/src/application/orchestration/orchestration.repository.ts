/**
 * 编排（`orchestrations`）与执行态镜像（`orchestration_executions`）的**持久化端口**。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `orchestrations` / `orchestration_executions` 表
 *     （列集、CHECK 约束、唯一键 `(tenant_id, project_id, environment_id, name, version)`）；
 *   - `docs/contracts/openapi.yaml` 的 `Orchestration` / `OrchestrationExecution` schema；
 *   - `docs/contracts/orchestration.md` §7（执行态镜像）与 §8（API 用法）。
 *
 * ## 为什么执行态镜像的**写**分成两半
 *
 * `orchestration_executions` 的行由**两个进程**共同触碰：
 *
 *   - `apps/api` 在提交时创建行（`status='running'`，带回 `execution_id`）；
 *   - `apps/orchestrator-service`（Temporal worker）回写 `node_states` 与终态。
 *
 * ES-04 禁止 apps 互相 import，所以两边**各写各的 SQL**——这是刻意的：
 * 两边的写入语义**不同**（api 只创建，worker 只更新状态与节点态），
 * 共用一段 SQL 反而会让"谁能改什么"这条边界糊掉。
 * 为此本端口只暴露 api 侧需要的写操作，worker 侧的写路径在 worker 进程内独立。
 *
 * ## 租户与项目边界来自 `ctx`，不是入参
 *
 * 与告警、任务等切片一致（C-10）：命令对象里**没有** `project_id`，
 * 调用方无法把编排查到别的项目下。
 */

import type { RequestContext } from "@agentvisor/tenancy";
import type { OrchestrationDocument } from "@agentvisor/orchestration";

import type {
  NodeState as OrchestrationNodeState,
  OrchestrationExecutionStatus,
  OrchestrationStatus,
} from "../../domain/orchestration/orchestration";

/**
 * 编排期望态、执行态与节点态的类型**不在这里定义**——
 * 它们住在 `domain/orchestration/orchestration.ts`（DDL 的 CHECK 约束是唯一真源）。
 *
 * 应用层**引用**领域类型而不是**复制**一份：复制出来的第二套枚举
 * 会在 DDL 改值时静默漂移，而漂移的方向是"代码认为合法的状态，数据库不接受"。
 */
export type {
  OrchestrationStatus,
  OrchestrationExecutionStatus,
  NodeStateStatus,
} from "../../domain/orchestration/orchestration";

/** 执行态镜像里**一个节点**的状态（编排契约 §7）。 */
export type { OrchestrationNodeState };

/** 一条编排。 */
export interface OrchestrationEntry {
  /** `orc_` + 26 位 ULID。 */
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  readonly environment_id: string;
  readonly name: string;
  readonly version: string;
  /** 已存档的 DSL——**不可修改**（O-07 / ADR-0017 决策 5）。 */
  readonly dsl: OrchestrationDocument;
  readonly status: OrchestrationStatus;
  /** 最近一次提交时的 Temporal 工作流标识。 */
  readonly temporal_workflow_id: string | undefined;
  /** 最近一次提交时的 Temporal 运行 ID。 */
  readonly temporal_run_id: string | undefined;
  readonly last_execution_id: string | undefined;
  readonly last_execution_status: OrchestrationExecutionStatus | undefined;
  readonly created_by: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 一条执行态镜像记录。 */
export interface OrchestrationExecutionEntry {
  /** `exec_` + 26 位 ULID。 */
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  readonly orchestration_id: string;
  readonly temporal_run_id: string;
  readonly status: OrchestrationExecutionStatus;
  readonly trace_id: string | undefined;
  readonly inputs: Record<string, unknown>;
  readonly outputs: Record<string, unknown> | undefined;
  readonly error_code: number | undefined;
  readonly error_message: string | undefined;
  /** 节点态镜像（`[]` 表示还没有节点开始）。 */
  readonly node_states: readonly OrchestrationNodeState[];
  readonly started_at: string;
  readonly finished_at: string | undefined;
}

/** 分页结果（AI-14）。 */
export interface OrchestrationPage {
  readonly items: readonly OrchestrationEntry[];
  readonly total: number;
}

/** 执行记录的分页结果（AI-14）。 */
export interface OrchestrationExecutionPage {
  readonly items: readonly OrchestrationExecutionEntry[];
  readonly total: number;
}

/** 新建编排时要写入的字段。 */
export interface OrchestrationInsert {
  readonly environment_id: string;
  readonly name: string;
  readonly version: string;
  readonly dsl: OrchestrationDocument;
  readonly created_by: string;
}

/**
 * 更新编排时要写入的字段。
 *
 * **只有 `name` 与 `version` 是可改的**：
 *
 *   - `dsl` 不可改——O-07（已保存的 DSL 不可修改）；
 *   - `environment_id` 不可改——编排的运行环境是它与能力目录的**作用域锚点**，
 *     搬家会让历史执行的语义与新执行对不上，也会让 O-05 的判定失去依据。
 */
export interface OrchestrationUpdate {
  readonly name: string;
  readonly version: string;
}

/** 提交执行时写入镜像行的字段。 */
export interface OrchestrationExecutionInsert {
  /** 由调用方（用例）生成的 `exec_` id——它要出现在 202 响应里。 */
  readonly id: string;
  readonly orchestration_id: string;
  readonly temporal_run_id: string;
  readonly trace_id: string | undefined;
  readonly inputs: Record<string, unknown>;
  readonly started_at: string;
}

/** 提交执行后回写到编排行的 Temporal 关联。 */
export interface OrchestrationTemporalBinding {
  readonly workflow_id: string;
  readonly run_id: string;
  readonly execution_id: string;
}

/** 编排的持久化端口。 */
export interface OrchestrationRepository {
  /** 列出编排（分页）。租户与项目边界在 SQL 里收口。 */
  list(ctx: RequestContext, page: number, pageSize: number): Promise<OrchestrationPage>;

  /** 按 id 查一条编排；本租户视野里查不到返回 `null`。 */
  find(ctx: RequestContext, orchestrationId: string): Promise<OrchestrationEntry | null>;

  /**
   * 新建编排。
   *
   * 唯一键 `(tenant_id, project_id, environment_id, name, version)` 冲突时，
   * 由实现抛 `10005 CONFLICT`（409）——**不覆盖**已有版本。
   */
  insert(ctx: RequestContext, input: OrchestrationInsert): Promise<OrchestrationEntry>;

  /** 更新编排的 `name` / `version`；编排不存在返回 `null`。 */
  update(
    ctx: RequestContext,
    orchestrationId: string,
    input: OrchestrationUpdate,
  ): Promise<OrchestrationEntry | null>;

  /** 列出某条编排的执行记录（分页）。编排不存在时返回空页。 */
  listExecutions(
    ctx: RequestContext,
    orchestrationId: string,
    page: number,
    pageSize: number,
  ): Promise<OrchestrationExecutionPage>;

  /**
   * 创建执行态镜像行（提交时）。
   *
   * **幂等**：同 id 重复写入**不覆盖**已有行——首个写入者胜出。
   * 理由与 `IdempotencyStore` 相同：`request_hash` 与 `response_data`
   * 必须来自**同一个请求**。
   */
  insertExecution(
    ctx: RequestContext,
    input: OrchestrationExecutionInsert,
  ): Promise<OrchestrationExecutionEntry>;

  /** 回写编排行的 Temporal 关联（`temporal_*` / `last_execution_*`）。 */
  bindTemporalRun(
    ctx: RequestContext,
    orchestrationId: string,
    binding: OrchestrationTemporalBinding,
  ): Promise<void>;

  /**
   * 查环境（`name` 进 O-05 的错误消息，`project_id` 用于归属判定）。
   *
   * 查不到返回 `null`——调用方据此判断"环境不在本租户视野里"。
   */
  findEnvironment(
    ctx: RequestContext,
    environmentId: string,
  ): Promise<{ readonly name: string; readonly project_id: string } | null>;
}

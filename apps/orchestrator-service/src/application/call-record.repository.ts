/**
 * 调用记录（`call_records`）的**写入端口**（Port）。
 *
 * 契约依据：
 *   - `docs/data/database-ddl.sql` 的 `call_records`（列集与 CHECK 约束）；
 *   - `docs/contracts/orchestration.md` §2.1（编排的 `agent` 节点命中结果写入
 *     `call_records`，`call_kind='orchestration'`）；
 *   - `docs/conflict-ledger.md` C-21（`version_id` + `hit_weight`）、C-22（补列）。
 *
 * ## 为什么编排只需要**写**、不需要读
 *
 * 编排产生的调用记录只被两类消费者读：`call_records` 的查询端点（api）
 * 与指标聚合（worker-alert）。两者都不在编排进程里——所以这里**只暴露写入**。
 *
 * 暴露一个用不到的读方法，只会让"编排也能读调用流水"这种错觉成立，
 * 而真要读的时候还得再抄一遍分页与数据范围过滤（RP-06 / C-45）。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 调用类型（DDL CHECK 闭集）。编排只写 `orchestration`。 */
export type OrchestrationCallKind = "orchestration";

/** 调用结果（DDL CHECK 闭集）。 */
export type OrchestrationCallOutcome =
  "success" | "biz_error" | "timeout" | "rejected" | "adapter_error" | "platform_error";

/** 一条编排调用记录。 */
export interface OrchestrationCallRecordEntry {
  readonly call_id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  readonly environment_id: string;
  readonly deployment_id: string;
  readonly agent_id: string;
  /** 命中的版本（灰度结果，C-21）。 */
  readonly version_id: string;
  readonly capability: string;
  /** 调用方：编排发起时是 `orchestration:<orchestration_id>`。 */
  readonly caller_id: string | undefined;
  readonly call_kind: OrchestrationCallKind;
  readonly result: OrchestrationCallOutcome;
  /** 智能体侧的业务错误码。 */
  readonly biz_code: number | undefined;
  /** 智能体侧的 HTTP 状态码。 */
  readonly http_status: number | undefined;
  readonly duration_ms: number | undefined;
  /** 被命中部署的原始灰度权重（C-21）。 */
  readonly hit_weight: number | undefined;
  readonly input_size: number | undefined;
  readonly output_size: number | undefined;
  readonly error_message: string | undefined;
  readonly trace_id: string;
  readonly request_id: string;
  readonly started_at: string;
  readonly finished_at: string | undefined;
  /** 结构化附加信息（**不放全文**）。 */
  readonly meta: Record<string, unknown>;
}

/** 调用记录的写入端口。 */
export interface OrchestrationCallRecordRepository {
  /** 写入一条调用记录。 */
  insert(ctx: RequestContext, entry: OrchestrationCallRecordEntry): Promise<void>;
}

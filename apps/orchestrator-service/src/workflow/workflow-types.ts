/**
 * workflow 层的**共享形状**。
 *
 * 单独一个文件的原因：它们被**两个**模块需要——
 * `workflow-node-executor.ts`（节点执行）与 `orchestration-v1.workflow.ts`（工作流本体）——
 * 而它们之间**不能**互相 import 出一堆类型（`import/no-cycle` 是 error）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §7（执行态镜像）、§8.2（`run` 的返回）。
 */

import type { OrchestrationWorkflowInput } from "@agentvisor/protocol";

/** 一次编排执行的**结论**。 */
export interface OrchestrationWorkflowResult {
  /** 编排是否跑完（跑完 ≠ 成功：失败也算"跑完了"）。 */
  readonly status: "completed" | "failed";
  /** 最终输出（`end` 节点的 `output_map`）。 */
  readonly outputs: Record<string, unknown>;
  /** 失败时的错误码（契约 §8.4）。 */
  readonly error_code?: number;
  /** 失败时的错误描述。 */
  readonly error_message?: string;
}

/** 一次编排执行的**作用域**（与 Activity 入参里的作用域同形）。 */
export interface WorkflowRunScope {
  readonly tenant_id: string;
  readonly project_id: string;
  readonly environment_id: string;
  readonly orchestration_id: string;
  readonly execution_id: string;
  readonly trace_id: string;
}

/**
 * 审批信号的载荷（与契约 §2.4 的语义对应）。
 *
 * 真源在 `@agentvisor/protocol`——**发**信号的那一侧也要拿到同一个形状，
 * 而 ES-04 禁止 apps 互相 import。
 */
export type { OrchestrationApprovalSignal } from "@agentvisor/protocol";

/** 工作流函数的形状（注册表与子工作流调用都用它）。 */
export type OrchestrationWorkflowFn = (
  input: OrchestrationWorkflowInput,
) => Promise<OrchestrationWorkflowResult>;

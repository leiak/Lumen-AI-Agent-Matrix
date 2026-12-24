/**
 * 编排工作流（`schema_version = "1.0"`）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §2（8 种节点）、§3（边与表达式）、
 * §4（并行与聚合）、§7（执行态镜像）、§8.2（`run` 的返回）；
 * [ADR-0004](../../../docs/adr/0004-temporal-as-orchestration-engine.md)
 * （平台只做定义 / 校验 / 存储 / 执行态镜像展示，执行由 Temporal 承载）；
 * [ADR-0017](../../../docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md)
 * 决策 1（`schema_version` 是真源）、决策 2（workflow type 命名）、决策 5（重放一致）。
 *
 * ## 这个函数是"编排"的**全部**平台侧语义
 *
 * 它做的事，按顺序：
 *
 *   1. 登记审批信号处理器（**同步**登记，见下）；
 *   2. 幂等确保执行态镜像行存在；
 *   3. 交给**执行模型**（`runOrchestration`）跑那张图；
 *   4. 每个节点批次结束时把节点态**回写**到镜像；
 *   5. 落终态，回写镜像；
 *   6. 返回结论。
 *
 * 它**不做**的事：不自己实现 DAG 调度（那是执行模型的事）、
 * 不直接查库（那是 Activity 的事）、不自己实现表达式求值
 * （那是 `RuntimeEvaluator` 的事）。
 *
 * ## 为什么失败是"**正常返回**"而不是"抛异常"
 *
 * 编排失败（某个节点失败）是**业务结论**，不是程序崩溃。
 * 抛异常会让 Temporal 把这次运行标成 `Failed`——那会让
 * "编排跑完了但结论是失败"与"编排崩了"在引擎侧**分不清**。
 *
 * 所以：工作流**正常结束**，返回 `{status: "failed", error_code, error_message}`；
 * 执行态镜像是结果的**唯一真源**。同理，父编排失败**不会**连带终止子编排
 * （子编排自己也有镜像行、也有终态）。
 *
 * ## 为什么审批处理器要**同步**登记
 *
 * Temporal 的信号在处理器就绪前会被**缓冲**（不会丢）。
 * 但我们的处理器是"按 `node_id` 找等待者"的——它必须在**第一个 await 之前**
 * 就位，否则先到的批准会找不到等待者。
 *
 * `setHandler` 放在函数体的第一句（同步执行），信号到达时
 * 要么处理器已就绪，要么已被缓冲、等登记时补发。
 *
 * ## Activity 层的重试是**关掉**的
 *
 * `runAgentNode` 的 Activity 重试次数被显式设成 1：
 * 能力调用**可能已经有副作用**，让引擎在背后重试 = 重复调用一次智能体。
 * 重试必须是**编排语义**的一部分（看得见、可控），而不是引擎的隐式行为。
 * 节点级重试在 workflow 侧按错误码执行（见 `workflow-node-executor.ts`）。
 */

import { defineSignal, proxyActivities, setHandler, workflowInfo } from "@temporalio/workflow";

import {
  ERROR_CODES,
  ORCHESTRATION_APPROVAL_SIGNAL,
  type OrchestrationApprovalSignal,
  type OrchestrationWorkflowInput,
} from "@agentvisor/protocol";

import type {
  OrchestrationAgentActivities,
  OrchestrationMirrorActivities,
  OrchestrationSubflowActivities,
} from "../activities/orchestration-activity-types";
import { runOrchestration } from "../domain/execution";
import type { OrchestrationExecutionObserver, OrchestrationRunResult } from "../domain/execution";
import { RuntimeEvaluator } from "../domain/expressions";
import { ApprovalRegistry } from "./approval-registry";
import { describeError } from "./workflow-support";
import { WorkflowNodeExecutor } from "./workflow-node-executor";
import type { OrchestrationWorkflowResult, WorkflowRunScope } from "./workflow-types";

/** 审批信号的定义（模块级，与工作流代码无关）。 */
const approvalSignal = defineSignal<[OrchestrationApprovalSignal]>(ORCHESTRATION_APPROVAL_SIGNAL);

/**
 * 能力调用 Activity 的超时。
 *
 * `startToCloseTimeout` 是"单次尝试"的兜底；**节点的有效超时**由
 * `AgentNodeService` 按"节点 `timeout_ms` / Manifest `runtime.timeout_ms` /
 * 部署超时"三者中最严格者算出来（契约 §2.9）。
 * 这里给一个比任何节点超时都宽松的值——真正的判定在服务里。
 */
const AGENT_ACTIVITY_TIMEOUT = "23h";

/** 幂等 Activity（镜像回写、子编排加载）的超时与重试。 */
const IDEMPOTENT_ACTIVITY_OPTIONS = {
  startToCloseTimeout: "30s",
  scheduleToCloseTimeout: "2m",
  retry: { maximumAttempts: 3, initialInterval: "1s" },
} as const;

/**
 * 编排工作流（DSL 规范版本 `1.0`）。
 *
 * @param input 工作流入参（提交时钉进事件历史的那一份）。
 * @returns 执行的结论。
 */
export async function orchestrationV1Workflow(
  input: OrchestrationWorkflowInput,
): Promise<OrchestrationWorkflowResult> {
  const scope: WorkflowRunScope = {
    tenant_id: input.tenant_id,
    project_id: input.project_id,
    environment_id: input.environment_id,
    orchestration_id: input.orchestration_id,
    execution_id: input.execution_id,
    trace_id: input.trace_id,
  };

  const approvals = new ApprovalRegistry();
  // **同步**登记：见文件头的「为什么审批处理器要同步登记」。
  setHandler(approvalSignal, (payload: OrchestrationApprovalSignal) => {
    approvals.deliver(payload);
  });

  const agentActs = proxyActivities<OrchestrationAgentActivities>({
    startToCloseTimeout: AGENT_ACTIVITY_TIMEOUT,
    scheduleToCloseTimeout: "24h",
    retry: { maximumAttempts: 1 },
  });
  const mirrorActs = proxyActivities<OrchestrationMirrorActivities>(IDEMPOTENT_ACTIVITY_OPTIONS);
  const subflowActs = proxyActivities<OrchestrationSubflowActivities>(IDEMPOTENT_ACTIVITY_OPTIONS);

  const info = workflowInfo();
  await mirrorActs.beginExecution({
    ...scope,
    temporal_run_id: info.runId,
    inputs: input.inputs,
    started_at: nowIso(),
  });

  const executor = new WorkflowNodeExecutor(agentActs, subflowActs, scope, approvals);
  const observer: OrchestrationExecutionObserver = {
    publish: async (states): Promise<void> => {
      await mirrorActs.writeExecutionState({ ...scope, node_states: states });
    },
  };

  const result = await runSafely(input, executor, observer);

  await mirrorActs.finishExecution({
    ...scope,
    status: result.status,
    outputs: result.outputs,
    ...(result.error_code === undefined ? {} : { error_code: result.error_code }),
    ...(result.error_message === undefined ? {} : { error_message: result.error_message }),
    node_states: result.node_states,
    finished_at: nowIso(),
  });

  return {
    status: result.status,
    outputs: result.outputs,
    ...(result.error_code === undefined ? {} : { error_code: result.error_code }),
    ...(result.error_message === undefined ? {} : { error_message: result.error_message }),
  };
}

/**
 * 跑执行模型，并把**任何**异常都翻译成失败结论。
 *
 * 执行模型本身是纯的，理论上不会抛；这里兜底是因为
 * "工作流因未捕获异常而崩掉"与"编排跑完了但失败"在引擎侧**分不清**。
 */
async function runSafely(
  input: OrchestrationWorkflowInput,
  executor: WorkflowNodeExecutor,
  observer: OrchestrationExecutionObserver,
): Promise<OrchestrationRunResult> {
  try {
    return await runOrchestration(
      input.dsl,
      input.inputs,
      { evaluator: new RuntimeEvaluator(), executor },
      { now: nowIso, observer },
    );
  } catch (error) {
    return {
      status: "failed",
      outputs: {},
      node_states: [],
      error_code: ERROR_CODES.INTERNAL_ERROR,
      error_message: describeError(error),
    };
  }
}

/**
 * 当前时刻（ISO 8601）。
 *
 * workflow 沙箱把 `Date` 换成了引擎的**逻辑时钟**，所以这里的取值
 * 在重放时与第一次完全一致——这正是 ADR-0017 决策 5 要求的。
 */
function nowIso(): string {
  return new Date().toISOString();
}

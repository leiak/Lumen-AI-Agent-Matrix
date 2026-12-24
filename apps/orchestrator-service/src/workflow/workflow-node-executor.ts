/**
 * 编排的**节点执行器**（workflow 侧）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §2.1（`agent` 节点）、
 * §2.4（`human_approval`）、§2.5（`delay`）、§2.7（`subflow`）、
 * §2.9（节点 `timeout_ms` / `retry` / `allow_dangerous`）。
 *
 * ## 谁负责什么
 *
 * 执行模型（`../domain/execution`）负责**语义**：哪个节点在什么时候跑、
 * 点亮哪条边、失败了算什么。本文件负责**副作用**：
 *
 *   - `agent` → 调 Activity（能力调用在 Activity 里，因为它要查库、要发 HTTP）；
 *   - `human_approval` → 等一个**信号**；
 *   - `delay` → 等一个**定时器**；
 *   - `subflow` → 起一个**子工作流**。
 *
 * `condition` / `transform` / `parallel` / `end` **不经过这里**——
 * 它们没有副作用，由执行模型自己算完（§2.2 / §2.3 / §2.6 / §2.8）。
 *
 * ## 重试为什么在 **workflow 侧**
 *
 * 节点重试的判据是**错误码**（`retry_on` 是错误码白名单，
 * 空数组表示"只重试 `retryable=true` 的码"），
 * 而错误码只在 Activity 的**返回值**里（Activity 对业务失败**不抛异常**）。
 * 抛异常的 Activity 只能表达"这次调用失败了"，表达不了"失败成什么样"。
 *
 * 所以：Activity 返回 `{status, output?, error_code?, error_message?}`，
 * 重试循环在 workflow 里按错误码决定要不要再来一次。
 *
 * ## Activity 层的重试是**关掉**的
 *
 * `runAgentNode` 的 Activity 重试次数被显式设成 1：
 * 能力调用**可能已经有副作用**，让引擎在背后重试 = 重复调用一次智能体。
 * 重试必须是**编排语义**的一部分（看得见、可控），而不是引擎的隐式行为。
 */

import { executeChild, sleep as sleepDelay } from "@temporalio/workflow";
import type { ActivityInterfaceFor } from "@temporalio/workflow";
import {
  ERROR_CODES,
  isSupportedOrchestrationSchemaVersion,
  tryDeriveOrchestrationWorkflowType,
  type OrchestrationWorkflowInput,
} from "@agentvisor/protocol";

import type {
  OrchestrationAgentActivities,
  OrchestrationSubflowActivities,
  RunAgentNodeInput,
} from "../activities/orchestration-activity-types";
import type {
  OrchestrationNode,
  OrchestrationNodeExecution,
  OrchestrationNodeExecutor,
  OrchestrationNodeOutcome,
} from "../domain/execution";
import type {
  OrchestrationWorkflowFn,
  OrchestrationWorkflowResult,
  WorkflowRunScope,
} from "./workflow-types";
import type { ApprovalRegistry } from "./approval-registry";
import {
  describeError,
  isRetryableCode,
  nextBackoffMs,
  OrchestrationTimeoutError,
  readBackoffMs,
  readBackoffMultiplier,
  readMaxAttempts,
  readMaxBackoffMs,
  withTimeout,
} from "./workflow-support";

/** `agent` 节点的能力调用代理。 */
export type AgentActivityProxy = ActivityInterfaceFor<OrchestrationAgentActivities>;

/** 子编排的加载代理。 */
export type SubflowActivityProxy = ActivityInterfaceFor<OrchestrationSubflowActivities>;

/** 子编排的加载结论（只用到其中几个字段）。 */
interface PreparedSubflow {
  readonly orchestration_id: string;
  readonly execution_id: string;
  readonly schema_version?: string;
  readonly dsl: unknown;
}

/**
 * workflow 侧的节点执行器。
 *
 * 一次执行一个实例——它持有本次执行的作用域与审批登记簿。
 */
export class WorkflowNodeExecutor implements OrchestrationNodeExecutor {
  constructor(
    private readonly agentActs: AgentActivityProxy,
    private readonly subflowActs: SubflowActivityProxy,
    private readonly scope: WorkflowRunScope,
    private readonly approvals: ApprovalRegistry,
  ) {}

  /** 按节点类型分派。 */
  async execute(execution: OrchestrationNodeExecution): Promise<OrchestrationNodeOutcome> {
    const node = execution.node;
    try {
      switch (node.type) {
        case "agent":
          return await this.runAgent(node, execution);
        case "delay":
          return await this.runDelay(node);
        case "human_approval":
          return await this.runApproval(node);
        case "subflow":
          return await this.runSubflow(node, execution);
        default:
          return {
            status: "failed",
            error_code: ERROR_CODES.MANIFEST_INVALID,
            error_message: `节点类型 ${node.type} 不需要外部执行`,
          };
      }
    } catch (error) {
      return {
        status: "failed",
        error_code: ERROR_CODES.INTERNAL_ERROR,
        error_message: describeError(error),
      };
    }
  }

  /**
   * `agent` 节点：调一次能力调用（带节点级重试）。
   *
   * `allow_dangerous` 的闸门在 **Activity** 里（`AgentNodeService`）——
   * 平台在**发起调用之前**就把危险能力拦下来（契约 §2.1 常见误用 ③），
   * 一次 HTTP 都不发。
   *
   * ## 超时在**两处**生效
   *
   * 契约 §2.9：节点超时取"节点自己的 `timeout_ms`"与"Manifest 的
   * `runtime.timeout_ms`"中**更严格**的那个。两个都严格时，
   * Manifest 那个更紧 → Activity 自己先失败（`30002`/`30017`）；
   * 节点那个更紧 → 这里先超时（`30017`）。
   */
  private async runAgent(
    node: OrchestrationNode,
    execution: OrchestrationNodeExecution,
  ): Promise<OrchestrationNodeOutcome> {
    const agent = node.agent;
    if (agent === undefined) {
      return {
        status: "failed",
        error_code: ERROR_CODES.MANIFEST_INVALID,
        error_message: `agent 节点 ${node.id} 缺少 agent 定义`,
      };
    }
    const request = {
      ...this.scope,
      node_id: node.id,
      agent_name: agent.agent_name,
      agent_id: agent.agent_id,
      version: agent.version,
      capability: agent.capability,
      input: execution.inputs,
      allow_dangerous: node.allow_dangerous === true,
      timeout_ms: node.timeout_ms,
    };
    return this.runWithRetry(node, () => this.callAgent(node, request));
  }

  /**
   * 发起一次能力调用，并按节点的 `timeout_ms` 给它加一道超时。
   *
   * 超时被翻译成**失败结论**（`30017`）而不是异常——这样重试循环
   * 就能按 `retry_on` 判断它该不该再来一次（异常会绕过判定）。
   */
  private async callAgent(
    node: OrchestrationNode,
    request: RunAgentNodeInput,
  ): Promise<OrchestrationNodeOutcome> {
    const call = this.agentActs.runAgentNode(request);
    const timeoutMs = node.timeout_ms;
    if (timeoutMs === undefined) {
      return call;
    }
    try {
      return await withTimeout(call, timeoutMs);
    } catch (error) {
      if (error instanceof OrchestrationTimeoutError) {
        return {
          status: "failed",
          error_code: ERROR_CODES.ORCHESTRATION_NODE_TIMEOUT,
          error_message: `节点 ${node.id} 超过 ${timeoutMs} 毫秒未完成`,
        };
      }
      throw error;
    }
  }

  /**
   * `delay` 节点：纯等待。
   *
   * 节点自己的 `timeout_ms` 比 `delay_ms` 还短时，等待会**超时失败**
   * （`30017`，契约 §2.9）。
   */
  private async runDelay(node: OrchestrationNode): Promise<OrchestrationNodeOutcome> {
    const delayMs = node.delay_ms ?? 0;
    const timeoutMs = node.timeout_ms;
    try {
      if (timeoutMs !== undefined && timeoutMs < delayMs) {
        await withTimeout(sleepDelay(delayMs), timeoutMs);
      } else {
        await sleepDelay(delayMs);
      }
      return { status: "succeeded", output: { delayed_ms: delayMs } };
    } catch (error) {
      if (error instanceof OrchestrationTimeoutError) {
        return {
          status: "failed",
          error_code: ERROR_CODES.ORCHESTRATION_NODE_TIMEOUT,
          error_message: `延时节点 ${node.id} 超过 ${timeoutMs} 毫秒未完成`,
        };
      }
      throw error;
    }
  }

  /**
   * `human_approval` 节点：等一个**信号**。
   *
   * ## 拒绝**不是**失败
   *
   * 审批被拒 → 节点**成功**，输出 `{approved: false}`。
   * 路由交给下游的 `condition` 节点（契约 §2.4）——
   * "审批没过"是一条**业务路径**，不是"系统出错"。
   *
   * ## 超时**是**失败
   *
   * `approval_timeout_ms` 到期 → 节点失败（`30017`）：
   * 没人批 ≠ 没人反对，但平台**不能替人默认批准**，也不能无限期挂着。
   */
  private async runApproval(node: OrchestrationNode): Promise<OrchestrationNodeOutcome> {
    const timeoutMs = node.approval_timeout_ms;
    try {
      const approved = await this.approvals.wait(node.id, timeoutMs);
      return { status: "succeeded", output: { approved } };
    } catch (error) {
      if (error instanceof OrchestrationTimeoutError) {
        return {
          status: "failed",
          error_code: ERROR_CODES.ORCHESTRATION_NODE_TIMEOUT,
          error_message: `审批节点 ${node.id} 等待超时（${timeoutMs ?? 0} 毫秒）`,
        };
      }
      throw error;
    }
  }

  /**
   * `subflow` 节点：加载子编排 → 起一个**子工作流**。
   *
   * 子编排的 DSL 快照与子执行的镜像行 id 都由 Activity 备好
   * （见 `prepareSubflow`）——workflow 沙箱里没有密码学随机源，
   * ULID 只能在 Activity 里生成。
   */
  private async runSubflow(
    node: OrchestrationNode,
    execution: OrchestrationNodeExecution,
  ): Promise<OrchestrationNodeOutcome> {
    const name = node.subflow?.name;
    if (name === undefined || name.length === 0) {
      return {
        status: "failed",
        error_code: ERROR_CODES.MANIFEST_INVALID,
        error_message: `subflow 节点 ${node.id} 缺少 subflow.name`,
      };
    }
    const prepared = await this.subflowActs.prepareSubflow({ ...this.scope, name });
    const orchestrationId = prepared.orchestration_id;
    const executionId = prepared.execution_id;
    const dsl = prepared.dsl;
    if (
      !prepared.found ||
      orchestrationId === undefined ||
      executionId === undefined ||
      dsl === undefined
    ) {
      return {
        status: "failed",
        error_code: ERROR_CODES.NOT_FOUND,
        error_message: `子编排 ${name} 不存在`,
      };
    }
    const childType = this.resolveChildWorkflowType(prepared.schema_version);
    if (childType === undefined) {
      return {
        status: "failed",
        error_code: ERROR_CODES.INVALID_PARAM,
        error_message: `子编排 ${name} 的 schema_version 不受支持`,
      };
    }
    const child = await this.startChild(
      childType,
      name,
      { orchestration_id: orchestrationId, execution_id: executionId, dsl },
      execution,
    );
    if (child.status === "completed") {
      return { status: "succeeded", output: child.outputs };
    }
    return {
      status: "failed",
      error_code: child.error_code ?? ERROR_CODES.INTERNAL_ERROR,
      error_message: child.error_message ?? `子编排 ${name} 执行失败`,
    };
  }

  /** 由子编排的 `schema_version` 派生子工作流的类型（ADR-0017 决策 2）。 */
  private resolveChildWorkflowType(schemaVersion: string | undefined): string | undefined {
    if (schemaVersion === undefined || !isSupportedOrchestrationSchemaVersion(schemaVersion)) {
      return undefined;
    }
    return tryDeriveOrchestrationWorkflowType(schemaVersion) ?? undefined;
  }

  /** 起子工作流并等它跑完。 */
  private async startChild(
    childType: string,
    name: string,
    prepared: PreparedSubflow,
    execution: OrchestrationNodeExecution,
  ): Promise<OrchestrationWorkflowResult> {
    const childInput: OrchestrationWorkflowInput = {
      execution_id: prepared.execution_id,
      tenant_id: this.scope.tenant_id,
      project_id: this.scope.project_id,
      environment_id: this.scope.environment_id,
      orchestration_id: prepared.orchestration_id,
      dsl: prepared.dsl as OrchestrationWorkflowInput["dsl"],
      inputs: execution.inputs,
      trace_id: this.scope.trace_id,
    };
    return executeChild<OrchestrationWorkflowFn>(childType, {
      workflowId: `${name}__${prepared.execution_id}`,
      args: [childInput],
    });
  }

  /**
   * 节点级重试循环（契约 §2.9）。
   *
   * 判据：错误码在 `retry_on` 白名单里 ⇒ 重试；
   * `retry_on` 缺省或为空 ⇒ 只重试 `retryable=true` 的码。
   */
  private async runWithRetry(
    node: OrchestrationNode,
    call: () => Promise<OrchestrationNodeOutcome>,
  ): Promise<OrchestrationNodeOutcome> {
    const retry = node.retry;
    const maxAttempts = readMaxAttempts(retry?.max_attempts);
    const multiplier = readBackoffMultiplier(retry?.backoff_multiplier);
    const maxBackoffMs = readMaxBackoffMs(retry?.max_backoff_ms);
    let backoffMs = readBackoffMs(retry?.backoff_ms);
    for (let attempt = 1; ; attempt += 1) {
      const outcome = await call();
      if (outcome.status !== "failed") {
        return outcome;
      }
      if (attempt >= maxAttempts || !isRetryableCode(outcome.error_code, retry?.retry_on)) {
        return outcome;
      }
      await sleepDelay(backoffMs);
      backoffMs = nextBackoffMs(backoffMs, multiplier, maxBackoffMs);
    }
  }
}

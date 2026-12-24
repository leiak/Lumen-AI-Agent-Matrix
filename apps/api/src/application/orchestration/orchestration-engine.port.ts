/**
 * 编排引擎（Temporal 客户端）的**端口**。
 *
 * 契约依据：
 *   - `docs/adr/0004-temporal-as-orchestration-engine.md`——
 *     平台只做**定义 / 校验 / 存储 / 执行态镜像展示**，执行由 Temporal 承载；
 *     平台**不自研 DAG 引擎**，也**不做自研降级执行**；
 *   - `docs/contracts/orchestration.md` §8.2（提交）、§8.3（`50008` 引擎不可用）；
 *   - `docs/contracts/openapi.yaml` 的 `runOrchestration`（202 / 503）。
 *
 * ## 为什么这是一个**端口**而不是直接用 `@temporalio/client`
 *
 * 三条理由：
 *
 *   ① **用例层不认第三方 SDK**——`application` 层不该知道 Temporal 的
 *      连接方式、参数形状与错误类型（工程规范 §2.1 四层分工）；
 *   ② **可测**——用例的单元测试用假实现，不需要起一个 Temporal 服务；
 *   ③ **降级路径是显式的**——引擎不可用时的行为被写进端口契约
 *      （抛 `50008` → HTTP 503），而不是散落在实现里。
 *
 * ## 平台**不**暴露 Temporal 内部操作
 *
 * 端口只有"提交一次执行"这一个动作：没有"取消""重放""查询内部状态"。
 * 调用方拿到的只有 `workflow_id` / `run_id` / `execution_id` 三个标识
 * （编排契约 §8.2）。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { OrchestrationWorkflowInput } from "@agentvisor/protocol";

/**
 * 工作流入参的形状住在 `@agentvisor/protocol`。
 *
 * 提交方（`apps/api`）与执行方（`apps/orchestrator-service`）必须读
 * **同一份**定义：ES-04 禁止 `apps/` 互相 import，两份拷贝只要有一处
 * 字段名不同，症状就是"提交成功、worker 读到 `undefined`"——
 * **不会编译报错**。
 *
 * 它住在 `protocol`（而不是 `packages/orchestration`）还有一层**打包**上的理由：
 * 执行方跑在 Temporal 的受限沙箱里，沙箱只认白名单模块——
 * `packages/orchestration` 的出口带着 `ajv`，`protocol` 是零依赖的。
 */
export type { OrchestrationWorkflowInput } from "@agentvisor/protocol";

/** 提交一次执行所需的输入。 */
export interface OrchestrationStartRequest {
  /**
   * Temporal 工作流类型。
   *
   * 由 `dsl.schema_version` 派生（ADR-0017 决策 2）：
   * `agentvisor_orchestration__v<major>_<minor>`。
   * **平台内部标识**，不出现在 DSL 里，也不暴露给调用方。
   */
  readonly workflow_type: string;
  /**
   * Temporal 工作流标识。
   *
   * 取编排的 `name` + `version`（同名同版本 = 同一份定义 = 同一段历史），
   * 而不是每次提交都生成随机 id——那样每次重试都会变成一条**新的**历史。
   */
  readonly workflow_id: string;
  /** 工作流入参（会被钉进 Temporal 的事件历史，保证重放一致）。 */
  readonly input: OrchestrationWorkflowInput;
}

/** 提交一次执行的结果。 */
export interface OrchestrationStartResult {
  readonly workflow_id: string;
  readonly run_id: string;
}

/**
 * 编排引擎端口。
 *
 * ## 失败语义（**唯一**允许的失败方式）
 *
 * 实现**必须**把"引擎不可用"翻译成
 * `PlatformError(ERROR_CODES.TEMPORAL_UNAVAILABLE, "orchestration engine unavailable", { operation: "start_workflow" })`
 * ——编排契约 §8.3 规定的形状，HTTP 503。
 *
 * 平台**不做自研降级执行**（契约 §8.3）：引擎不可用时返回 503，
 * 而不是悄悄用自研调度器跑起来——两条执行路径的语义不一致
 * 是编排系统最经典的故障源。
 */
export interface OrchestrationEngine {
  /**
   * 提交一次执行。
   *
   * @throws 引擎不可用 → `50008 TEMPORAL_UNAVAILABLE`（HTTP 503）。
   */
  start(request: OrchestrationStartRequest): Promise<OrchestrationStartResult>;
}

/**
 * 把"引擎不可用"翻译成契约规定的错误。
 *
 * 放在**端口**这一侧（而不是实现里），是为了让"引擎不可用长什么样"
 * 成为**端口契约的一部分**：任何实现都必须给出同一个形状。
 */
export function temporalUnavailable(operation: string): PlatformError {
  return new PlatformError(ERROR_CODES.TEMPORAL_UNAVAILABLE, "orchestration engine unavailable", {
    operation,
  });
}

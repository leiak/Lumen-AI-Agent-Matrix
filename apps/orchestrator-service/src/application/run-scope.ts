/**
 * 一次编排执行的**作用域**。
 *
 * 契约依据：`docs/contracts/orchestration.md` §7（执行态镜像的字段）、
 * `@agentvisor/protocol` 的 `OrchestrationWorkflowInput`（提交时刻钉进工作流的入参）。
 *
 * ## 为什么 worker 需要一份"请求上下文"
 *
 * 仓储方法的入参统一是 `RequestContext`（`@agentvisor/tenancy`）——
 * 租户边界、项目边界、调用方都从那里来。worker **不是** HTTP 请求，
 * 没有"登录用户"，但它仍然要写库、仍然要受租户边界约束。
 *
 * 所以这里把工作流入参翻译成一份 `RequestContext`：
 *
 *   - `subject` = `orchestration:<orchestration_id>`——调用记录里的 `caller_id`
 *     记的是"是谁发起的调用"，编排发起的是**编排**，不是某个人；
 *   - `principal_type` = `platform`——这是平台自己发起的内部调用，
 *     不是某个用户扮演的角色；
 *   - `roles` = 空——worker **不做任何权限判定**（权限判定在 api 的接口层，
 *     ES-11），这里要的是租户与项目**边界**，不是授权。
 *
 * ## 为什么 `environment_id` 不进 `RequestContext`
 *
 * `RequestContext` 里没有环境——环境的边界在**数据**上（`agent_deployments.environment_id`），
 * 所以它作为方法参数显式传下去，而不是塞进上下文里当"隐式全局"。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 一次编排执行的作用域（工作流入参的形状）。 */
export interface OrchestrationRunScope {
  readonly tenant_id: string;
  readonly project_id: string;
  readonly environment_id: string;
  readonly orchestration_id: string;
  readonly execution_id: string;
  readonly trace_id: string;
}

/**
 * 把执行作用域翻译成仓储用的请求上下文。
 *
 * `principal_type` 固定为 `platform`：编排里的 `agent` 节点代表**平台**发起调用，
 * 不是某个用户——记成用户会让 `call_records.caller_id` 指向一个不存在的主体，
 * 而 invoker 的数据范围过滤（RP-06 / C-45）会因此把编排产生的调用**全部藏起来**。
 */
export function toRequestContext(scope: OrchestrationRunScope): RequestContext {
  return {
    tenant_id: scope.tenant_id,
    project_id: scope.project_id,
    subject: `orchestration:${scope.orchestration_id}`,
    principal_type: "platform",
    roles: [],
    trace_id: scope.trace_id,
    request_id: scope.execution_id,
  };
}

/**
 * 智能体在项目中的存在性查询（端口）。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `offlineAgent` / `onlineAgent`
 * （两者都声明 **404**）、`docs/domain/domain-model.md` §3（智能体是租户级目录对象，
 * 部署才是项目级绑定）。
 *
 * ## 为什么需要它
 *
 * `agents` 是**租户级**目录对象——同一个 agent 可以被部署到多个项目。
 * 而 `POST /v1/projects/{project_id}/agents/{agent_id}/offline` 是**项目级**端点：
 * 路径里的 `project_id` 与 `agent_id` 必须真的对应得上，否则就是对
 * "本项目里根本没有这个 agent" 的对象做操作。
 *
 * 真源是 `agent_deployments`（项目 ↔ agent 的绑定表），不是 `agents`。
 *
 * ## 为什么它**不是** `AgentInstanceRepository` 的一部分
 *
 * 实例是**运行副本**——智能体注册了但还没跑起来时，实例数为 0，
 * 但它在项目里是**存在**的。用实例数判断存在性会把"已注册未运行"误判成"不存在"。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 智能体项目归属查询端口。 */
export interface AgentProjectScopeRepository {
  /**
   * 该智能体在本项目里是否存在（任意未删除的部署）。
   *
   * 实现必须带 `tenant_id` 条件（R-05）；查不到返回 `false`（**不是**抛错）——
   * "不存在"是一个正常的判定结果，不是异常。
   */
  existsInProject(ctx: RequestContext, agentId: string, projectId: string): Promise<boolean>;
}

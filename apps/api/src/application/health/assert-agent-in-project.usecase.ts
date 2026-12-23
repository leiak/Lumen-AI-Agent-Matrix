/**
 * 前置校验用例：智能体必须存在于当前项目。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `offlineAgent` / `onlineAgent`
 * （两者都声明 **404**）、`docs/contracts/api-index.md` §8（端点矩阵）。
 *
 * ## 为什么单独一个用例
 *
 * 人工下线 / 重新上线是**项目级**端点，但智能体是**租户级**目录对象（C-06）。
 * 如果不校验"这个 agent 真的在本项目里"，运维就能对任意 `agent_id`（包括别的项目的）
 * 发起下线操作——虽然仓储层带 `tenant_id` 会挡住跨租户，但**同租户跨项目**就漏了。
 *
 * 把这条校验做成**独立用例**而不是塞进人工下线用例里，有两个好处：
 *
 *   ① 人工下线用例的依赖形状保持 `(实例仓储, 审计)`——
 *      它**没有**证据仓储，因此**不可能**写证据行（CT-50 / C-84 的结构保证）；
 *   ② 存在性校验与状态位操作**分离**：前者回答"对象在不在"，后者回答"标记改没改"。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AgentProjectScopeRepository } from "./agent-project-scope.repository";

/** 存在性校验命令。 */
export interface AssertAgentInProjectCommand {
  /** 目标智能体。 */
  readonly agent_id: string;
}

/** 校验用例：不存在 → `20013 AGENT_NOT_FOUND`（404）。 */
export class AssertAgentInProjectUseCase {
  constructor(private readonly scope: AgentProjectScopeRepository) {}

  async execute(command: AssertAgentInProjectCommand, ctx: RequestContext): Promise<void> {
    // 项目上下文来自路径（项目级端点），恒非空串。
    const projectId = ctx.project_id;
    const exists = await this.scope.existsInProject(ctx, command.agent_id, projectId);
    if (!exists) {
      throw new PlatformError(ERROR_CODES.AGENT_NOT_FOUND, "智能体不存在或不属于当前项目", {
        agent_id: command.agent_id,
        project_id: projectId,
      });
    }
  }
}

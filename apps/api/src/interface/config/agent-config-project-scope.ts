/**
 * 配置端点的**项目归属反查器**。
 *
 * 契约依据：
 *   - `docs/contracts/api-index.md` §2.1（B 类路径清单里 `putAgentConfig` 的
 *     归属反查方式是 `agent_id → agent_deployments.project_id`）；
 *   - `docs/conflict-ledger.md` **C-144**（配置视图锚定在部署上）；
 *   - `docs/contracts/api-index.md` AI-02（反查不到 → 404，无权 → 403，
 *     两者**不得**互相掩盖）。
 *
 * ## 为什么 B 类路径也要反查
 *
 * `/v1/agents/{agent_id}/config` 的路径里没有 `project_id`，
 * 但 `user` 主体的角色挂在**项目成员表**上（RP-03 / AS-11）——
 * 没有项目就不知道调用方是谁的角色，RBAC 根本无从判起。
 *
 * 所以这里复用 C 类路径那套反查机制：Guard 在鉴权**之前**反查归属项目，
 * 用它装配 `ctx.project_id`，`PermissionGuard` 再判权限点。
 *
 * ## 机器主体直接放行
 *
 * `agent` 主体不做 RBAC（RP-03），它的权限来自持有的凭证；
 * 反查对它没有意义，返回空串即可（`project_id` 恒为空串是 B 类端点的既有约定）。
 *
 * ## 为什么必须读 `deployment_id` 查询参数
 *
 * 一个智能体可以被部署到**多个项目**（智能体是租户级资产，C-06）。
 * 没有 `deployment_id` 时，"这个智能体属于哪个项目"可能无解——
 * 那时反查器明确报 `10001` 要求调用方补参数，而不是挑一个项目蒙混过关。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AgentConfigScopeResolver } from "../../application/config/config-scope";
import { optionalStringValue } from "../http/query";
import type { ProjectScopeResolver } from "../http/project-scope";

/** 反查器的注册名（与 `@ResolveProjectScope("agent_config")` 对应）。 */
export const AGENT_CONFIG_SCOPE_TOKEN = "agent_config";

/** 配置端点的项目作用域反查器。 */
export class AgentConfigProjectScopeResolver implements ProjectScopeResolver {
  constructor(private readonly scopes: AgentConfigScopeResolver) {}

  /**
   * 反查配置端点的归属项目。
   *
   * @throws PlatformError `10001`（缺 `agent_id` / 归属不唯一）/ `10004`（智能体不存在）
   *   / `40001`（不是该项目的成员）
   */
  async resolve(
    ctx: RequestContext,
    params: Readonly<Record<string, string | undefined>>,
    query?: Readonly<Record<string, unknown>>,
  ): Promise<string> {
    const agentId = params["agent_id"];
    if (agentId === undefined || agentId.length === 0) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "缺少 agent_id", {
        field: "agent_id",
        reason: "路径参数缺失",
      });
    }

    const deploymentId = optionalStringValue(query?.["deployment_id"], "deployment_id");
    return this.scopes.resolveProject(
      ctx,
      agentId,
      deploymentId === undefined ? undefined : deploymentId,
    );
  }
}

/**
 * 配置视图的**作用域解析**——"这个智能体的配置"到底指哪一份。
 *
 * **契约依据**：`docs/conflict-ledger.md` **C-144**（配置视图的锚点）。
 *
 * ## 为什么必须先锚定一条部署
 *
 * 六层继承里，**部署层与实例层是逐部署 / 逐实例的**（SC-02 / SC-01）：
 * 同一个智能体在 dev 与 prod 各有一条部署，两条部署的部署层配置**互不相同**。
 * 而端点路径是 `/v1/agents/{agent_id}/config`——**路径里没有部署**。
 *
 * 于是"这个智能体的配置"是个**没有答案的问题**，除非补一条规则。
 * C-144 的裁决是：**配置视图锚定在部署上**，部署按下面三条规则解析。
 *
 * ## 三条解析规则
 *
 *   ① 显式给了 `deployment_id` → 用它；不属于该智能体 / 不存在 → `10004`。
 *   ② 没给，且该智能体在调用方可见范围内**恰好一条**部署 → 用它。
 *   ③ 没给，且**没有**部署 → 只合并 platform + tenant 两层（`scope='agent'`）。
 *
 * **多于一条**不是"随便挑一条"——那是 10001：
 * 挑错了会把另一个环境的配置当成当前配置发下去，
 * 而智能体会照着它改自己的行为（比如把 prod 的超时改成 dev 的值）。
 * 宁可让调用方补一个参数，也不能让它拿到一份"碰巧选中"的配置。
 *
 * ## 可见范围为什么对用户主体要按项目收紧
 *
 * 智能体是**租户级目录对象**（C-06），可以被部署到多个项目。
 * 一个只在 A 项目有权限的用户，绝不能通过这个端点读到 B 项目的部署层配置——
 * 那是**越权读**。所以用户主体只看到"自己作为成员的项目"里的部署；
 * 机器主体（智能体自己）没有项目上下文，看到本租户内的全部部署（B 类约定，AI-24）。
 *
 * ## 两级解析的分工
 *
 * | 阶段               | 由谁做                                   | 产出                       |
 * | ------------------ | ---------------------------------------- | -------------------------- |
 * | Guard（鉴权之前）  | `resolveProject`（接口层反查器调用）     | `ctx.project_id`（用户主体）|
 * | 用例（鉴权之后）    | `resolve`（本文件）                     | 锚定的部署 + 视图作用域     |
 *
 * Guard 那一级必须**先于** RBAC：用户的角色挂在项目上，没有项目就无从判权限。
 * 所以"这个智能体属于哪个项目"这件事在反查阶段就得有个答案。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AgentConfigRepository, AgentDeploymentRef } from "./config.repository";

/** 解析结果。 */
export interface ResolvedConfigScope {
  /** 锚定的部署；`null` = 该智能体还没有任何部署。 */
  readonly deployment: AgentDeploymentRef | null;
  /** 视图作用域：`deployment` = 有部署；`agent` = 无部署时的兜底视图。 */
  readonly scope: "agent" | "deployment";
  /** 作用域标识。 */
  readonly scope_id: string;
}

/**
 * 用户主体的项目过滤值。
 *
 * `undefined` = 不按项目过滤（机器主体）。
 * **不用空串表示"不过滤"**——空串是 fail-closed 的"命中 0 行"（AI-24）。
 */
export function projectFilterFor(ctx: RequestContext): string | undefined {
  if (ctx.principal_type !== "user") {
    return undefined;
  }
  if (ctx.project_id.length === 0) {
    // 用户主体走到这里说明 Guard 没解析出项目——那是装配错误，不是调用方的错。
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "缺少 project_id", {
      field: "project_id",
      reason: "路径参数缺失",
    });
  }
  return ctx.project_id;
}

/** 配置作用域解析器。 */
export class AgentConfigScopeResolver {
  constructor(private readonly repository: AgentConfigRepository) {}

  /**
   * 反查配置端点的**归属项目**（Guard 在鉴权之前调用）。
   *
   * @param deploymentId 显式指定的部署 id（可选）
   * @returns 归属项目 id；机器主体返回空串（它不需要项目上下文）
   * @throws PlatformError `10004`（智能体不存在或尚未部署）/ `40001`（不是该项目的成员）
   *   / `10001`（跨多个项目，必须显式指定 `deployment_id`）
   */
  async resolveProject(
    ctx: RequestContext,
    agentId: string,
    deploymentId?: string,
  ): Promise<string> {
    // 机器主体没有项目上下文，也不做 RBAC（RP-03）——反查对它没有意义。
    if (ctx.principal_type !== "user") {
      return "";
    }

    const visible = await this.repository.listAgentDeploymentsForMember(ctx, agentId, ctx.subject);

    if (deploymentId !== undefined) {
      const owned = visible.find((item) => item.deployment_id === deploymentId);
      if (owned !== undefined) {
        return owned.project_id;
      }
      // 指定的部署不在"我是成员"的部署里：**先**确认它到底存不存在。
      // 不存在 → 404；存在但我不是其项目成员 → 403。
      // 两者**不得**混为一谈（AI-02）。
      const deployment = await this.repository.findDeployment(ctx, agentId, deploymentId);
      if (deployment === null) {
        throw new PlatformError(ERROR_CODES.NOT_FOUND, "部署不存在", {
          agent_id: agentId,
          deployment_id: deploymentId,
        });
      }
      throw new PlatformError(ERROR_CODES.PROJECT_FORBIDDEN, "无权访问该智能体所在项目", {
        agent_id: agentId,
        deployment_id: deploymentId,
      });
    }

    const first = visible[0];
    if (first === undefined) {
      // 一条都看不到：要么这个智能体压根没有部署，要么它部署在我不是成员的项目里。
      // 这两种情况要分开——否则就变成了用 404 掩盖越权探测。
      const all = await this.repository.listAgentDeployments(ctx, agentId);
      if (all.length === 0) {
        throw new PlatformError(ERROR_CODES.NOT_FOUND, "智能体不存在或尚未部署", {
          agent_id: agentId,
        });
      }
      throw new PlatformError(ERROR_CODES.PROJECT_FORBIDDEN, "无权访问该智能体所在项目", {
        agent_id: agentId,
      });
    }

    const projects = new Set(visible.map((item) => item.project_id));
    if (projects.size > 1) {
      // 跨多个项目 → 项目本身就定不下来（RBAC 需要唯一项目上下文）。
      throw new PlatformError(
        ERROR_CODES.INVALID_PARAM,
        "该智能体在多个项目中有部署，必须显式指定 deployment_id",
        {
          field: "deployment_id",
          reason: `该智能体在当前可见范围内分布于 ${projects.size} 个项目，必须显式指定 deployment_id`,
        },
      );
    }
    return first.project_id;
  }

  /**
   * 解析配置视图的作用域。
   *
   * @param deploymentId 显式指定的部署 id（可选）
   * @throws PlatformError `10004`（部署不存在）/ `10001`（部署不唯一）
   */
  async resolve(
    ctx: RequestContext,
    agentId: string,
    deploymentId?: string,
  ): Promise<ResolvedConfigScope> {
    if (deploymentId !== undefined) {
      const deployment = await this.repository.findDeployment(ctx, agentId, deploymentId);
      if (deployment === null) {
        // 不属于该智能体与不存在**报同一个码**——区分开就成了
        // "这条部署存在但不属于你"的探测器。
        throw new PlatformError(ERROR_CODES.NOT_FOUND, "部署不存在", {
          agent_id: agentId,
          deployment_id: deploymentId,
        });
      }
      // 纵深防御：用户主体只能操作**自己项目里**的部署。
      // 反查阶段已经判过一遍，这里再判一次——因为用例可能被别的入口直接调用。
      const projectId = projectFilterFor(ctx);
      if (projectId !== undefined && deployment.project_id !== projectId) {
        throw new PlatformError(ERROR_CODES.PROJECT_FORBIDDEN, "无权访问该智能体所在项目", {
          agent_id: agentId,
          deployment_id: deploymentId,
        });
      }
      return { deployment, scope: "deployment", scope_id: deployment.deployment_id };
    }

    const deployments = await this.repository.listAgentDeployments(
      ctx,
      agentId,
      projectFilterFor(ctx),
    );
    const first = deployments[0];
    if (first === undefined) {
      return { deployment: null, scope: "agent", scope_id: agentId };
    }
    if (deployments.length > 1) {
      throw new PlatformError(
        ERROR_CODES.INVALID_PARAM,
        "该智能体有多条部署，必须显式指定 deployment_id",
        {
          field: "deployment_id",
          reason: `该智能体在当前可见范围内共有 ${deployments.length} 条部署，必须显式指定 deployment_id`,
        },
      );
    }
    return { deployment: first, scope: "deployment", scope_id: first.deployment_id };
  }
}

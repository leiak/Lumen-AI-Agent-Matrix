/**
 * 告警**目标解析**（把一条规则翻译成"这一轮要看哪些 agent"）。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` §2.1（`target_type` 与 `target_id` 的三种组合）、
 *     R-04 / R-05（目标与 ID 前缀的耦合）、R-27（默认规则作用于项目内**全部**智能体）、
 *     R-47（注入前的 ID 前缀与字符集校验）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 5 第 16 条（`target_type='project'` 时 `$agent_id` 是项目内全部 agent 的
 *     alternation；集合为空 → 本轮**不评估**）。
 *
 * ## 三种目标，三种解析
 *
 * | `target_type` | 解析结果                                                     |
 * | ------------- | ------------------------------------------------------------ |
 * | `agent`       | 带 `target_id` → 就这一个 agent；不带 → 项目内**全部** agent |
 * | `deployment`  | 该部署所属的 agent（部署 ID 本身另行注入 `$deployment_id`）  |
 * | `project`     | 项目内**全部** agent                                          |
 *
 * ## 为什么"不带 `target_id` 的 `agent`"也合法
 *
 * §2.1 与 R-04 说 `target_type='agent'` 必须带 `target_id`，但 **R-27** 说
 * 平台默认规则用的正是 `target_type='agent'` + `target_id=NULL`
 * （"作用于项目内全部智能体"）。这两条在**用户建规则**的路径上不冲突
 * （API 的语义校验会拒绝 `agent` + 空 `target_id`），但在**默认规则**这条
 * 播种路径上会同时成立。
 *
 * 所以解析器必须**同时**支持两种形态：把"不带 `target_id`"解释成
 * "项目内全部 agent"，而不是当成数据错误——否则平台预置的默认规则
 * 会在引擎里**永远解析不出目标**，从而**永远不评估**（静默失效）。
 *
 * ## 为什么"项目内全部 agent"取自 `agent_deployments`
 *
 * 指标标签闭集里只有 `agent_id`（没有 `deployment_id`，见可观测性 §4.1），
 * 所以"项目内有哪些 agent"这件事只能由**部署**回答：
 * 一个没有任何部署的 agent 不会产生任何指标，把它算进目标集合只是白查一次。
 * 软删除的部署（`status='deleted'`）同样不算——它已经不再承载流量。
 *
 * 本文件属于 infrastructure 层：允许碰数据库（工程规范 ES-12）。
 */

import type { Pool } from "pg";
import { TenantRepository } from "@agentvisor/db";
import type {
  AlertEvaluationRule,
  AlertTargetResolverPort,
  AlertTenantScope,
} from "@agentvisor/alert/application";
import type { AlertTargetBinding } from "@agentvisor/alert/domain";

/** `agent_deployments` 的一行（只取需要的列）。 */
interface DeploymentAgentRow {
  readonly agent_id: string;
}

/**
 * 告警目标解析器。
 *
 * 每条 SQL 都带 `tenant_id` 条件（ES-56），并在带租户上下文的事务里执行（C-10）。
 */
export class PostgresAlertTargetResolver
  extends TenantRepository
  implements AlertTargetResolverPort
{
  constructor(pool: Pool) {
    super(pool);
  }

  async resolve(ctx: AlertTenantScope, rule: AlertEvaluationRule): Promise<AlertTargetBinding> {
    switch (rule.target_type) {
      case "agent":
        // 带 `target_id` → 就这一个 agent（R-04）。
        // 不带 → 项目内全部 agent（R-27 的默认规则形态）。
        return rule.target_id === undefined
          ? this.resolveProjectAgents(ctx, rule)
          : {
              tenant_id: ctx.tenant_id,
              project_id: rule.project_id,
              agent_ids: [rule.target_id],
              deployment_id: undefined,
            };

      case "deployment":
        return this.resolveDeploymentAgent(ctx, rule);

      case "project":
        return this.resolveProjectAgents(ctx, rule);

      default:
        // `target_type` 的 CHECK 约束保证不会走到这里；真走到了说明库里被写坏了。
        throw new Error(`未知的告警目标类型：${String(rule.target_type)}`);
    }
  }

  /** 部署目标 → 该部署所属的 agent。 */
  private async resolveDeploymentAgent(
    ctx: AlertTenantScope,
    rule: AlertEvaluationRule,
  ): Promise<AlertTargetBinding> {
    const deploymentId = rule.target_id;
    if (deploymentId === undefined) {
      // R-04：`deployment` 目标必须带 `target_id`。到这里说明数据被写坏了。
      throw new Error("部署类型的告警规则缺少 target_id");
    }
    const agentId = await this.findDeploymentAgent(ctx, rule.project_id, deploymentId);
    return {
      tenant_id: ctx.tenant_id,
      project_id: rule.project_id,
      // 找不到部署（或它已被软删除）→ 目标集合为空 → 本轮**跳过**，
      // 而不是"条件不满足"（决策 5 第 16 条）。
      agent_ids: agentId === undefined ? [] : [agentId],
      deployment_id: deploymentId,
    };
  }

  /** 查部署所属的 agent；不存在或已软删除则返回 `undefined`。 */
  private async findDeploymentAgent(
    ctx: AlertTenantScope,
    projectId: string,
    deploymentId: string,
  ): Promise<string | undefined> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<DeploymentAgentRow>(
        `SELECT agent_id
           FROM agent_deployments
          WHERE tenant_id = $1
            AND project_id = $2
            AND id = $3
            AND status <> 'deleted'
          LIMIT 1`,
        [ctx.tenant_id, projectId, deploymentId],
      );
      return result.rows[0]?.agent_id;
    });
  }

  /** 项目目标 → 项目内全部（未软删除的）agent。 */
  private async resolveProjectAgents(
    ctx: AlertTenantScope,
    rule: AlertEvaluationRule,
  ): Promise<AlertTargetBinding> {
    const agentIds = await this.listProjectAgentIds(ctx, rule.project_id);
    return {
      tenant_id: ctx.tenant_id,
      project_id: rule.project_id,
      agent_ids: agentIds,
      deployment_id: undefined,
    };
  }

  /** 列出项目内全部 agent（去重，按 ID 排序——保证分批结果稳定）。 */
  private async listProjectAgentIds(
    ctx: AlertTenantScope,
    projectId: string,
  ): Promise<readonly string[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<DeploymentAgentRow>(
        `SELECT DISTINCT agent_id
           FROM agent_deployments
          WHERE tenant_id = $1
            AND project_id = $2
            AND status <> 'deleted'
          ORDER BY agent_id ASC`,
        [ctx.tenant_id, projectId],
      );
      return result.rows.map((row) => row.agent_id);
    });
  }
}

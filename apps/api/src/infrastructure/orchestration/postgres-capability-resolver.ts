/**
 * O-05 的能力存在性判定（PostgreSQL 实现）。
 *
 * 契约依据：
 *   - `docs/contracts/orchestration.md` §5.5（O-05：`agent_name + capability`
 *     必须存在于目标项目、目标环境的**已部署**智能体中）、§2.1（灰度权重路由）；
 *   - `docs/data/database-ddl.sql` 的 `agents` / `agent_versions` / `capabilities` /
 *     `agent_deployments` 四张表。
 *
 * ## 判定链：部署 → 智能体 → 版本 → 能力
 *
 * ```text
 * agent_deployments (project_id, environment_id, status='enabled')
 *        └── agents        (name, status='active')
 *               └── agent_versions (status='active')
 *                      └── capabilities (name)
 * ```
 *
 * 四层**每一层都要判**：
 *
 *   - 部署必须是 `enabled`——O-05 要的是"**已部署**"的智能体；
 *   - 智能体不能 `archived` / `deleted`；
 *   - 版本不能 `deprecated` / `retired`；
 *   - 能力名必须在该版本上声明。
 *
 * 只判"能力存在"而不判"部署可用"，会让一条编排引用一个**根本没上线**的智能体——
 * 保存时通过，运行时才发现调不通。**保存时能过、运行时才炸**是最贵的一种错。
 *
 * ## 为什么 `version_id` 也参与判定
 *
 * `agent_deployments.version_id` 指向**当前生效的版本**——部署可以指向某个特定版本
 * （灰度）。能力是挂在**版本**上的（`capabilities.agent_version_id`），
 * 所以判定必须沿版本走，不能只看智能体名下有没有这个能力名。
 */

import type { Pool } from "pg";
import { TenantRepository } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";
import type { CapabilityResolver } from "@agentvisor/orchestration";

import type { OrchestrationCapabilitySource } from "../../application/orchestration/orchestration-validation";

/**
 * 能力解析器的 PostgreSQL 实现。
 *
 * ## 为什么按作用域"现取"解析器
 *
 * 判定依赖 `(tenant_id, project_id, environment_id)`——三者都来自**请求上下文**，
 * 而用例是**单例**。把作用域烤进解析器实例会让一个请求的租户上下文
 * 泄漏到另一个请求的判定里（串味）。因此这里每次调用都现取一个**闭包**，
 * 闭包捕获的是本次请求的作用域。
 */
export class PostgresCapabilityResolver
  extends TenantRepository
  implements OrchestrationCapabilitySource
{
  constructor(pool: Pool) {
    super(pool);
  }

  forScope(ctx: RequestContext, environmentId: string): CapabilityResolver {
    return {
      exists: async (agentName: string, capability: string): Promise<boolean> =>
        this.exists(ctx, environmentId, agentName, capability),
    };
  }

  /** 能力是否存在。 */
  private async exists(
    ctx: RequestContext,
    environmentId: string,
    agentName: string,
    capability: string,
  ): Promise<boolean> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ found: number }>(
        `SELECT 1 AS found
           FROM agent_deployments d
           JOIN agents a
             ON a.id = d.agent_id
            AND a.tenant_id = d.tenant_id
           JOIN agent_versions v
             ON v.id = d.version_id
            AND v.tenant_id = d.tenant_id
           JOIN capabilities c
             ON c.agent_version_id = v.id
            AND c.tenant_id = d.tenant_id
          WHERE d.tenant_id = $1
            AND d.project_id = $2
            AND d.environment_id = $3
            AND d.status = 'enabled'
            AND d.deleted_at IS NULL
            AND a.name = $4
            AND a.status = 'active'
            AND v.status = 'active'
            AND c.name = $5
          LIMIT 1`,
        [ctx.tenant_id, ctx.project_id, environmentId, agentName, capability],
      );
      return result.rows.length > 0;
    });
  }
}

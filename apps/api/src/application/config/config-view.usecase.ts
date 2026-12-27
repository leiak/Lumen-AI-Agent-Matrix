/**
 * 配置视图用例（`GET /v1/agents/{agent_id}/config`）。
 *
 * **契约依据**：
 *   - `docs/security/secrets-config.md` §1 / §2 / §6（合并算法与 ETag）；
 *   - `docs/conflict-ledger.md` **C-144**（锚点与作用域）；
 *   - `docs/contracts/openapi.yaml` 的 `getAgentConfig`。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器（ES-10 / ES-11 / ES-12）。
 *
 * ## 为什么读配置要**一次**把六层都读回来
 *
 * 智能体按心跳节奏轮询这个端点（secrets-config §6.3 的"轮询兜底"）——每 30 秒一次。
 * 六层各查一次就是六次往返，延迟与连接占用都会翻六倍。
 * 所以这里先算出**要读哪些作用域**，再一次性读回来、按层分组。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import { computeConfigETag } from "./config-etag";
import { latestUpdatedAt, mergeLayers, sumVersion, type JsonObject } from "./config-merge";
import {
  PLATFORM_SCOPE_ID,
  type AgentConfigRepository,
  type ConfigItemRow,
  type ConfigScope,
} from "./config.repository";
import type { AgentConfigScopeResolver } from "./config-scope";

/** 配置视图（`openapi` 的 `AgentConfig` schema）。 */
export interface AgentConfigView {
  /** 视图作用域：有部署时是 `deployment`，无部署时是 `agent`。 */
  readonly scope: "agent" | "deployment";
  /** 作用域标识。 */
  readonly scope_id: string;
  /** 合并后的配置项。 */
  readonly items: JsonObject;
  /** 参与合并的配置项的版本合计（单调递增）。 */
  readonly version: number;
  /** 最近一次更新时间；**没有任何配置项时省略**。 */
  readonly updated_at?: string;
}

/** 读配置的结果：视图 + ETag。 */
export interface AgentConfigResult {
  readonly view: AgentConfigView;
  /** 合并结果的弱 ETag（SC-23）。 */
  readonly etag: string;
}

/** 读配置命令。 */
export interface GetAgentConfigCommand {
  readonly agent_id: string;
  /** 显式锚定的部署 id（可选）。 */
  readonly deployment_id?: string;
}

/** 读配置用例。 */
export class GetAgentConfigUseCase {
  constructor(
    private readonly repository: AgentConfigRepository,
    private readonly scopes: AgentConfigScopeResolver,
  ) {}

  async execute(command: GetAgentConfigCommand, ctx: RequestContext): Promise<AgentConfigResult> {
    const scope = await this.scopes.resolve(ctx, command.agent_id, command.deployment_id);
    const layers = await this.readLayers(ctx, scope.deployment);
    const items = mergeLayers(layers);
    const updatedAt = latestUpdatedAt(layers);
    const view: AgentConfigView = {
      scope: scope.scope,
      scope_id: scope.scope_id,
      items,
      version: sumVersion(layers),
      ...(updatedAt === undefined ? {} : { updated_at: updatedAt }),
    };
    return { view, etag: computeConfigETag(items) };
  }

  /**
   * 读出参与合并的全部层。
   *
   * **层的顺序就是优先级顺序**（SC-01，从低到高）——
   * 顺序错了，合并结果就是错的，而且**不会报错**（只是值不对）。
   */
  private async readLayers(
    ctx: RequestContext,
    deployment: {
      readonly project_id: string;
      readonly environment_id: string;
      readonly deployment_id: string;
    } | null,
  ): Promise<readonly (readonly ConfigItemRow[])[]> {
    const scopes: ConfigScope[] = [
      { scope_type: "platform", scope_id: PLATFORM_SCOPE_ID },
      { scope_type: "tenant", scope_id: ctx.tenant_id },
    ];

    if (deployment !== null) {
      scopes.push({ scope_type: "project", scope_id: deployment.project_id });
      scopes.push({ scope_type: "environment", scope_id: deployment.environment_id });
      scopes.push({ scope_type: "deployment", scope_id: deployment.deployment_id });

      // 实例层是**最高层**：同一部署下的多个副本各自带实例层配置。
      // 按 instance_id 升序逐层合并——顺序固定，结果才可复现（SC-01 / SC-08）。
      // 排序放在**用例**里而不是只靠仓储的 `ORDER BY`：合并顺序一旦不固定，
      // 同一份配置就会算出两个不同的 ETag，智能体的增量拉取永远拿不到 304。
      const instanceIds = await this.repository.listInstanceIds(ctx, deployment.deployment_id);
      for (const instanceId of [...instanceIds].sort()) {
        scopes.push({ scope_type: "instance", scope_id: instanceId });
      }
    }

    const rows = await this.repository.listItems(ctx, scopes);
    return scopes.map((scope) =>
      rows.filter((row) => row.scope_type === scope.scope_type && row.scope_id === scope.scope_id),
    );
  }
}

/**
 * 配置写入用例（`PUT /v1/agents/{agent_id}/config`）。
 *
 * **契约依据**：
 *   - `docs/security/secrets-config.md` SC-02（写**部署层**配置项）、§6（ETag 与增量拉取）；
 *   - `docs/conflict-ledger.md` **C-144**（锚点与并发语义）；
 *   - `docs/contracts/openapi.yaml` 的 `putAgentConfig`；
 *   - `docs/platform/audit-events.md`（`config.update` 是闭集内的动作名）；
 *   - ADR-0010 决策 1 / 10（发件箱与 `dedupe_key` 的构造）。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器（ES-10 / ES-11 / ES-12）。
 *
 * ## 一次写入 = 三张表、一个事务
 *
 *   ① `agent_config_items` —— 配置项本体；
 *   ② `audit_events`      —— `config.update`（A-03：写操作 100% 留痕）；
 *   ③ `event_outbox`      —— `config.updated`（ADR-0010 决策 1）。
 *
 * 三者在**同一个事务**里落库。分成两次写就会出现"配置改了但没有审计"
 * 或"审计写了但配置没改"——前者让合规对账缺行，后者让审计说谎。
 *
 * ## 写入是**部分覆盖**，删除靠显式 `null`
 *
 * 请求体里**没出现**的键**不动**（保留原值）；要删掉某个键，
 * 把它写成 `null`（SC-05：高层 `null` 覆盖低层值并删除该键）。
 * "整个替换"会让智能体一次调用丢掉别人刚写的键——
 * 而配置是**共享**的（部署层配置被该部署下的所有实例共用）。
 *
 * ## 并发闸门用 `If-Match`
 *
 * 客户端回带它上次看到的 `ETag`；服务端算出的当前 ETag 与之不符 → `409`。
 * 不带 `If-Match` 就是**无条件覆盖**（last-write-wins）——
 * 这是给"我就是要把这个键改掉"准备的快捷路径。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { etagMatches } from "./config-etag";
import type { AgentConfigRepository } from "./config.repository";
import type { AgentConfigScopeResolver } from "./config-scope";
import type { GetAgentConfigUseCase, AgentConfigResult } from "./config-view.usecase";

/** 写配置命令。 */
export interface PutAgentConfigCommand {
  readonly agent_id: string;
  /** 显式锚定的部署 id（可选）。 */
  readonly deployment_id?: string;
  /** 要写入的键值对（顶层键 → 值）。`null` 表示删除该键。 */
  readonly items: Readonly<Record<string, unknown>>;
  /** 客户端回带的 ETag（乐观并发闸门）。 */
  readonly if_match?: string;
}

/** 写配置用例。 */
export class PutAgentConfigUseCase {
  constructor(
    private readonly repository: AgentConfigRepository,
    private readonly scopes: AgentConfigScopeResolver,
    private readonly view: GetAgentConfigUseCase,
  ) {}

  /**
   * 写入部署层配置项。
   *
   * @throws PlatformError `10004`（该智能体没有可写配置的部署）/ `10005`（ETag 不匹配）
   */
  async execute(command: PutAgentConfigCommand, ctx: RequestContext): Promise<AgentConfigResult> {
    const scope = await this.scopes.resolve(ctx, command.agent_id, command.deployment_id);
    const deployment = scope.deployment;
    if (deployment === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "该智能体没有可写配置的部署", {
        agent_id: command.agent_id,
      });
    }

    // 写前读一次：既是 `If-Match` 的比较基准，也是"写完长什么样"的基线。
    const before = await this.view.execute(
      {
        agent_id: command.agent_id,
        ...(command.deployment_id === undefined ? {} : { deployment_id: command.deployment_id }),
      },
      ctx,
    );

    if (command.if_match !== undefined && !etagMatches(command.if_match, before.etag)) {
      throw new PlatformError(ERROR_CODES.CONFLICT, "配置已被他人修改，请刷新后重试", {
        agent_id: command.agent_id,
        deployment_id: deployment.deployment_id,
        expected_etag: command.if_match,
        current_etag: before.etag,
      });
    }

    // 只写**键名**，不写值：值里可能有 `secret://` 引用，
    // 而审计详情是要被人翻出来看的（A-14 / ES-61）。
    //
    // 键名用的是 `changed_fields` 而不是 `keys`：脱敏管线按**键名包含 `key`**
    // 整体删除该键（A-39），`keys` 会被自己的脱敏规则删掉——审计里就什么都不剩了。
    const changedFields = Object.keys(command.items).sort();
    await this.repository.applyDeploymentConfig(ctx, {
      deployment_id: deployment.deployment_id,
      items: command.items,
      audit: {
        action: "config.update",
        resource_type: "config",
        resource_id: deployment.deployment_id,
        detail: {
          agent_id: command.agent_id,
          deployment_id: deployment.deployment_id,
          scope: "deployment",
          scope_id: deployment.deployment_id,
          changed_fields: changedFields,
        },
      },
      outbox: {
        event_type: "config.updated",
        aggregate_type: "deployment",
        aggregate_id: deployment.deployment_id,
        payload: {
          agent_id: command.agent_id,
          deployment_id: deployment.deployment_id,
          scope: "deployment",
          scope_id: deployment.deployment_id,
          changed_fields: changedFields,
        },
      },
    });

    // 写完再读一次：返回给调用方的是**落库后的真实视图**
    // （含新的 `version` 与 `updated_at`），而不是"我们以为写进去了"的版本。
    return this.view.execute(
      {
        agent_id: command.agent_id,
        deployment_id: deployment.deployment_id,
      },
      ctx,
    );
  }
}

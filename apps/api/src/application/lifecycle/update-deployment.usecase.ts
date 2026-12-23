/**
 * 更新部署参数（灰度权重 / 展示名 / 部署层配置）。
 *
 * **契约依据**：`docs/contracts/openapi.yaml` 的 `updateDeployment`、
 * `docs/domain/lifecycle-and-drift.md` §4.3、`docs/contracts/api-index.md` §8。
 *
 * ## 本用例**不改期望态**
 *
 * 期望态迁移走 `enable` / `disable` / `offline` / `online`；
 * 这里只改"路由单元"上的可变参数。权重调整**立即生效**，
 * 不需要重启智能体或重新注册（C-21）。
 *
 * ## 灰度收敛的终态约定
 *
 * 同一 `(project_id, environment_id, agent_id)` 下最终应当只剩**一条** `enabled` 部署
 * 且 `weight=100`，其余为 `disabled`。本端点**不强制**这个不变量——
 * 强制它会在"调权重"与"停用部署"之间制造顺序耦合，
 * 而契约把两件事分给了两个端点。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器、不含数据库驱动。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AuditSink } from "../audit/audit-sink";
import type { DeploymentRepository } from "./deployment.repository";

/** 更新部署的命令。 */
export interface UpdateDeploymentCommand {
  readonly agent_id: string;
  readonly deployment_id: string;
  /** 灰度权重；未提供表示"不改"。 */
  readonly weight?: number;
  /** 展示名覆盖；`""` 表示清除覆盖；未提供表示"不改"。 */
  readonly display_name_override?: string;
  /** 部署层配置；未提供表示"不改"。 */
  readonly config?: Record<string, unknown>;
}

/** 更新部署的结果。 */
export interface UpdateDeploymentResult {
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly version_id: string;
  readonly weight: number;
  readonly display_name_override: string | undefined;
  /** 本次实际改动的字段名（写进审计详情）。 */
  readonly changed_fields: readonly string[];
}

/** 更新部署参数用例。 */
export class UpdateDeploymentUseCase {
  constructor(
    private readonly repository: DeploymentRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: UpdateDeploymentCommand,
    ctx: RequestContext,
  ): Promise<UpdateDeploymentResult> {
    const deployment = await this.repository.findDeployment(
      ctx,
      command.agent_id,
      command.deployment_id,
    );
    if (deployment === null) {
      throw new PlatformError(ERROR_CODES.DEPLOYMENT_NOT_FOUND, "部署不存在");
    }

    const changedFields: string[] = [];

    if (command.weight !== undefined) {
      changedFields.push("weight");
      await this.repository.updateDeployment(ctx, deployment.deployment_id, {
        weight: command.weight,
      });
    }

    if (command.display_name_override !== undefined) {
      changedFields.push("display_name_override");
      await this.repository.updateDeployment(ctx, deployment.deployment_id, {
        // 空字符串表示"清除覆盖"——落库写 NULL，而不是空串。
        display_name_override:
          command.display_name_override === "" ? null : command.display_name_override,
      });
    }

    if (command.config !== undefined) {
      changedFields.push("config");
      await this.repository.upsertDeploymentConfig(ctx, deployment.deployment_id, command.config);
    }

    if (changedFields.length > 0) {
      await this.audit.record(ctx, {
        action: "deployment.update",
        resource_type: "deployment",
        resource_id: deployment.deployment_id,
        detail: { changed_fields: changedFields },
      });
    }

    return {
      deployment_id: deployment.deployment_id,
      agent_id: deployment.agent_id,
      version_id: deployment.version_id,
      weight: command.weight ?? deployment.weight,
      display_name_override:
        command.display_name_override === ""
          ? undefined
          : (command.display_name_override ?? deployment.display_name_override),
      changed_fields: changedFields,
    };
  }
}

/**
 * 部署期望态迁移用例（启用 / 禁用）。
 *
 * **契约依据**：`docs/domain/state-machines.md` §2（期望态状态机）§5（派生态）、
 * `docs/contracts/openapi.yaml` 的 `enableDeployment` / `disableDeployment`、
 * `docs/contracts/error-codes.yaml`（`20011` / `20012`）、
 * `docs/platform/audit-events.md` §5 / §6（动作名与 detail 键）。
 *
 * ## 为什么期望态迁移落在**部署**粒度
 *
 * `agent_deployments` 的唯一键含 `(environment_id, version_id)`——灰度期同一智能体
 * 在同一环境下**同时存在多条部署**。若"禁用"作用在智能体粒度，LF-08 的灰度收敛终态
 * （"单一版本 weight=100，其余 disabled"）永远无法达成：停旧版本会连带停掉新版本。
 * 所以期望态迁移是**部署**上的动作，路由单元（deployment）才是被管理的对象。
 *
 * ## 三条硬规则
 *
 * ① **期望态只能由管理操作写**（state-machines §2）：观测态（心跳 / 探测 / 状态上报）
 *    永远不碰 `status`——所以本用例只写 `status`，不写 `agent_instances.health_status`。
 * ② **变更必须写审计**（I-3）：每一次**实际发生的**状态变更都留痕；幂等命中不写。
 * ③ **非法迁移要能自解释**（`20012`）：错误详情里带上当前态、尝试的动作、
 *    当前态下可用的动作，调用方不必再查一次文档就知道下一步该做什么。
 *
 * ## 幂等
 *
 * 对已是目标态的部署重复调用返回 200 且 `changed = false`，**不写库、不写审计**——
 * 与 `deprecateAgentVersion` 的幂等语义一致（version-compat §9.5）。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器、不含数据库驱动。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AuditSink } from "../audit/audit-sink";
import type { DeploymentRepository } from "./deployment.repository";
import {
  resolveDeploymentTransition,
  runtimeStatusAfterTransition,
  type DeploymentAction,
} from "../../domain/lifecycle/deployment-state-machine";

/** 期望态迁移的命令。 */
export interface DeploymentStateCommand {
  readonly agent_id: string;
  readonly deployment_id: string;
}

/** 期望态迁移的结果。 */
export interface DeploymentStateResult {
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly version_id: string;
  /** 迁移后的期望态。 */
  readonly status: string;
  /** true = 本次真的发生了状态变更；false = 幂等命中（状态未变）。 */
  readonly changed: boolean;
}

/** 动作 → 审计动作名（审计动作枚举的唯一真源是 audit-events §5，不得临时拼接）。 */
const AUDIT_ACTION: Readonly<Record<DeploymentAction, string>> = {
  enable: "deployment.enable",
  disable: "deployment.disable",
};

/** 期望态迁移的共用实现。 */
async function runTransition(
  action: DeploymentAction,
  repository: DeploymentRepository,
  audit: AuditSink,
  command: DeploymentStateCommand,
  ctx: RequestContext,
): Promise<DeploymentStateResult> {
  const deployment = await repository.findDeployment(ctx, command.agent_id, command.deployment_id);
  if (deployment === null) {
    throw new PlatformError(ERROR_CODES.DEPLOYMENT_NOT_FOUND, "部署不存在");
  }

  const transition = resolveDeploymentTransition(deployment.status, action);

  // 非法迁移：把"当前态 / 尝试的动作 / 可用动作"一并带回，调用方无需再查文档。
  if (!transition.allowed) {
    throw new PlatformError(ERROR_CODES.DEPLOYMENT_STATE_INVALID, "部署期望态不允许该迁移", {
      current_state: transition.current_status,
      attempted_action: transition.attempted_action,
      allowed_actions: transition.allowed_actions,
    });
  }

  // 幂等命中：状态不变，不写库、不写审计。
  if (transition.idempotent) {
    return {
      deployment_id: deployment.deployment_id,
      agent_id: deployment.agent_id,
      version_id: deployment.version_id,
      status: deployment.status,
      changed: false,
    };
  }

  const applied = await repository.transitionDeploymentStatus(ctx, deployment.deployment_id, {
    from_status: deployment.status,
    to_status: transition.target_status,
    runtime_status: runtimeStatusAfterTransition(transition.target_status),
  });

  // 乐观锁未命中 = 状态在"读"与"写"之间被别人改过。
  // 此时**不能**用自己读到的旧状态去覆盖别人的意图——重新读一次，按实际状态报错。
  if (!applied) {
    const current = await repository.findDeployment(ctx, command.agent_id, command.deployment_id);
    if (current === null) {
      throw new PlatformError(ERROR_CODES.DEPLOYMENT_NOT_FOUND, "部署不存在");
    }
    const latest = resolveDeploymentTransition(current.status, action);
    throw new PlatformError(ERROR_CODES.DEPLOYMENT_STATE_INVALID, "部署期望态已被并发修改", {
      current_state: latest.current_status,
      attempted_action: latest.attempted_action,
      allowed_actions: latest.allowed_actions,
    });
  }

  await audit.record(ctx, {
    action: AUDIT_ACTION[action],
    resource_type: "deployment",
    resource_id: deployment.deployment_id,
    detail: {
      from_status: deployment.status,
      to_status: transition.target_status,
    },
  });

  return {
    deployment_id: deployment.deployment_id,
    agent_id: deployment.agent_id,
    version_id: deployment.version_id,
    status: transition.target_status,
    changed: true,
  };
}

/** 启用部署（期望态 → `enabled`）。 */
export class EnableDeploymentUseCase {
  constructor(
    private readonly repository: DeploymentRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: DeploymentStateCommand,
    ctx: RequestContext,
  ): Promise<DeploymentStateResult> {
    return runTransition("enable", this.repository, this.audit, command, ctx);
  }
}

/** 禁用部署（期望态 → `disabled`）。 */
export class DisableDeploymentUseCase {
  constructor(
    private readonly repository: DeploymentRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: DeploymentStateCommand,
    ctx: RequestContext,
  ): Promise<DeploymentStateResult> {
    return runTransition("disable", this.repository, this.audit, command, ctx);
  }
}

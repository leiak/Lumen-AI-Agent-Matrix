/**
 * 部署参数更新的**持久化端口**（Port）。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `updateDeployment`
 * （`PATCH /v1/projects/{project_id}/agents/{agent_id}/deployments/{deployment_id}`）、
 * `docs/contracts/api-index.md` §8、`docs/domain/lifecycle-and-drift.md` §4.3。
 *
 * **本端点不改期望态**：期望态迁移走 `enable` / `disable` / `offline` / `online`，
 * 这里只改"路由单元"上的可变参数（灰度权重 / 展示名 / 部署层配置）。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 部署记录（`agent_deployments` 的只读投影）。 */
export interface DeploymentRecord {
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly version_id: string;
  readonly environment_id: string;
  readonly project_id: string;
  /** 期望态（C-05：期望态 / 观测态二分）。 */
  readonly status: string;
  /** 灰度权重（C-21：同组 `enabled` 部署按权重归一化加权随机）。 */
  readonly weight: number;
  readonly display_name_override: string | undefined;
  readonly updated_at: string;
}

/** 部署参数补丁（未出现的字段表示"不改"）。 */
export interface DeploymentPatch {
  readonly weight?: number;
  /** `undefined` = 不改；`null` = 清除覆盖（落库写 NULL）。 */
  readonly display_name_override?: string | null;
}

/** 期望态迁移（部署粒度）。 */
export interface DeploymentStatusTransition {
  /** 迁移前的期望态（乐观锁条件）。 */
  readonly from_status: string;
  /** 迁移后的期望态。 */
  readonly to_status: string;
  /**
   * 迁移后派生态缓存列 `runtime_status` 的取值。
   *
   * 派生规则见 `docs/domain/state-machines.md` §5：期望态优先——
   * `disabled` 恒为 `disabled`；回到 `enabled` 时观测证据尚未重新评估
   * （I-8：期望态 disabled 期间观测态冻结在 `unknown`），因此为 `unknown`。
   */
  readonly runtime_status: string;
}

/** 部署参数的持久化端口。 */
export interface DeploymentRepository {
  /** 按 `(agent_id, deployment_id)` 查部署。 */
  findDeployment(
    ctx: RequestContext,
    agentId: string,
    deploymentId: string,
  ): Promise<DeploymentRecord | null>;

  /** 更新部署的可变参数。 */
  updateDeployment(
    ctx: RequestContext,
    deploymentId: string,
    patch: DeploymentPatch,
  ): Promise<void>;

  /**
   * 迁移部署的期望态。
   *
   * 实现必须带**乐观锁条件**（`status = from_status`）：期望态是"人写的意图"，
   * 两个人同时点"启用/禁用"时，后写的那一次不能悄悄覆盖前一次已经生效的意图。
   *
   * @returns `true` = 迁移已落库；`false` = 当前态已被并发改动（未命中乐观锁）。
   */
  transitionDeploymentStatus(
    ctx: RequestContext,
    deploymentId: string,
    transition: DeploymentStatusTransition,
  ): Promise<boolean>;

  /**
   * 写入部署层配置项（作用域 L5）。
   *
   * 落在 `agent_config_items`（`scope_type='deployment'`）——这是配置合并算法的
   * 唯一真源（SC-02）；`agent_deployments.config` 列不参与合并。
   */
  upsertDeploymentConfig(
    ctx: RequestContext,
    deploymentId: string,
    config: Record<string, unknown>,
  ): Promise<void>;
}

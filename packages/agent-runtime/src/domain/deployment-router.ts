/**
 * 灰度路由选路（领域内核）。
 *
 * **契约依据**：
 *   - `docs/conflict-ledger.md` C-21；
 *   - `docs/domain/state-machines.md` §2 I-2（只有 `enabled` 参与路由）
 *     与 §6 路由算法（候选为空 → `30001 AGENT_OFFLINE`；`weight = 0` 不接流量）；
 *   - `docs/contracts/error-codes.yaml` `30001 AGENT_OFFLINE`。
 *
 * 本文件是**纯 TypeScript**：不引 NestJS、不引数据库驱动（ES-10）。
 *
 * ## 它的家
 *
 * 住在 `@agentvisor/agent-runtime`——灰度选路（C-21）同时服务 api 直调与
 * 编排 agent 节点（ES-04 / ES-14）。编排契约 §2.1 要求"按**灰度权重**路由到
 * 当前环境的 `enabled` 部署"，与这里的算法是**同一条**规则。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

/** 一条参与路由的部署（只含选路必需的字段）。 */
export interface RoutableDeployment {
  readonly deployment_id: string;
  readonly version_id: string;
  /** 灰度权重（DDL CHECK：0 ~ 10000；`0` 表示完全不接流量）。 */
  readonly weight: number;
}

/** 选路结果。 */
export interface RouteSelection {
  readonly deployment_id: string;
  /** C-21：命中结果要记 `call_records.version_id`。 */
  readonly version_id: string;
  /** C-21：命中结果要记 `call_records.hit_weight`（被命中部署的原始权重）。 */
  readonly hit_weight: number;
}

/** 选路上下文。 */
export interface RouteContext {
  /** 出错时写进 `details.agent_id`（`30001` 的必填 details 字段）。 */
  readonly agent_id: string;
  /** 随机源，值域 `[0, 1)`；缺省 `Math.random`。 */
  readonly random?: () => number;
}

/**
 * 按权重归一化加权随机选一条部署。
 *
 * @param deployments 候选部署（**只应包含 `status='enabled'` 的部署**——
 *   状态过滤是仓储层的 SQL 责任，不在领域层重复）。
 * @throws PlatformError `30001 AGENT_OFFLINE`——没有可接流量的部署。
 */
export function selectDeployment(
  deployments: readonly RoutableDeployment[],
  context: RouteContext,
): RouteSelection {
  const random = context.random ?? Math.random;
  const candidates = deployments.filter((item) => item.weight > 0);

  if (candidates.length === 0) {
    throw new PlatformError(ERROR_CODES.AGENT_OFFLINE, "智能体没有可接流量的部署", {
      agent_id: context.agent_id,
    });
  }

  const only = candidates[0];
  if (candidates.length === 1 && only !== undefined) {
    // 单条候选 100% 命中：**不消费随机数**——多一次随机就多一次不确定性，
    // 而单候选的结果本来就是确定的。
    return {
      deployment_id: only.deployment_id,
      version_id: only.version_id,
      hit_weight: only.weight,
    };
  }

  const total = candidates.reduce((sum, item) => sum + item.weight, 0);
  const point = random() * total;
  let accumulated = 0;
  for (const item of candidates) {
    accumulated += item.weight;
    if (point < accumulated) {
      return {
        deployment_id: item.deployment_id,
        version_id: item.version_id,
        hit_weight: item.weight,
      };
    }
  }

  // 浮点兜底：`point` 因舍入落在累计值之外时，取最后一条候选，
  // 绝不返回"没选到"这种状态——那会让调用凭空失败。
  const last = candidates[candidates.length - 1];
  if (last === undefined) {
    throw new PlatformError(ERROR_CODES.AGENT_OFFLINE, "智能体没有可接流量的部署", {
      agent_id: context.agent_id,
    });
  }
  return {
    deployment_id: last.deployment_id,
    version_id: last.version_id,
    hit_weight: last.weight,
  };
}

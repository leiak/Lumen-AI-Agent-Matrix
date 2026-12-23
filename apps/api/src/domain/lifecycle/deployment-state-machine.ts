/**
 * 部署期望态状态机（领域内核，纯函数）。
 *
 * **契约依据**：`docs/domain/state-machines.md` §2（期望态）与 §5（派生态）、
 * `docs/domain/lifecycle-and-drift.md` §4.3、`docs/contracts/error-codes.yaml`
 * （`20012 DEPLOYMENT_STATE_INVALID`）。
 *
 * ## 状态机
 *
 * ```text
 *   draft ──enable──▶ enabled ──disable──▶ disabled
 *     │                 │  ▲                   │
 *     │                 │  └── enable ─────────┘
 *     ▼                 ▼
 *   registering      deprecated ──enable──▶ enabled
 *     │                 │
 *     └──── delete ─────┴──▶ deleted（终态）
 * ```
 *
 * 完整迁移表以 [状态机 §2](./state-machines.md) 为唯一真源，本文件是它的**可执行副本**。
 *
 * ## 为什么期望态迁移必须落在**部署**粒度（不是智能体粒度）
 *
 * `agent_deployments` 的唯一键含 `(environment_id, version_id)`——灰度期同一智能体
 * 在同一环境下**同时存在多条部署**。若"禁用"作用在智能体粒度，灰度收敛的终态
 * （LF-08："单一版本 weight=100，其余 disabled"）就永远无法达成：停旧版本会连带
 * 停掉新版本。因此期望态迁移是**部署**上的动作。
 *
 * ## 为什么这里只有两个动作
 *
 * 状态机里还有 `registering`（注册后置流程）、`deprecated`（版本被取代）、
 * `deleted`（软删除）等迁移，但它们**不是端点动作**：前者由注册流程驱动，
 * 中者由版本生命周期驱动，第三者由删除流程驱动。期望态**只能**由管理操作写入
 * （state-machines §2），而管理动作当前只有"启用"与"禁用"两个端点——
 * 所以 `allowed_actions` 只列这两个，不臆造不存在的端点。
 *
 * 本文件是纯 TypeScript：不引 NestJS、不引数据库驱动（工程规范 ES-10）。
 */

import { isDeploymentStatus } from "@agentvisor/health/domain";
import type { DeploymentStatus, RuntimeStatus } from "@agentvisor/health/domain";

/**
 * 部署期望态的**闭集**与派生态的**取值域**由 `@agentvisor/health/domain` 单点定义。
 *
 * 为什么不是在这里再写一份：观测态切片（裁决器 + 派生态合成）与部署状态机
 * **都要**用这组取值，两份定义迟早漂移——而漂移的后果是"裁决器按旧的期望态判定"。
 * 真源只有一份（状态机 §2 / §5），谁需要就引用谁。
 *
 * 这里**再导出**一遍，是为了不打断 `apps/api` 内既有的引用路径。
 */
export type { DeploymentStatus, RuntimeStatus } from "@agentvisor/health/domain";
export {
  DEPLOYMENT_STATUSES,
  RUNTIME_STATUSES,
  isDeploymentStatus,
} from "@agentvisor/health/domain";

/** 管理动作（端点粒度）。 */
export type DeploymentAction = "enable" | "disable";

/** 状态 → 允许迁入的状态。`deleted` 为终态，映射为空数组（I-1）。 */
export const DEPLOYMENT_TRANSITIONS: Readonly<
  Record<DeploymentStatus, readonly DeploymentStatus[]>
> = {
  draft: ["registering", "enabled", "deleted"],
  registering: ["enabled", "draft", "deleted"],
  enabled: ["disabled", "deprecated", "deleted"],
  disabled: ["enabled", "deleted"],
  deprecated: ["deleted", "enabled"],
  deleted: [],
};

/** 动作 → 目标态。 */
export const DEPLOYMENT_ACTION_TARGET: Readonly<Record<DeploymentAction, DeploymentStatus>> = {
  enable: "enabled",
  disable: "disabled",
};

/**
 * 期望态迁移**之后**派生态缓存列 `runtime_status` 的取值。
 *
 * 派生规则（state-machines §5）是"期望态优先"：
 *
 * - 期望态 `disabled` / `deleted` → `disabled`（不论观测态如何）；
 * - 期望态 `draft` / `registering` → `unknown`；
 * - 期望态 `enabled` / `deprecated` → 由**观测态**决定（`online` / `degraded` / `offline` / `unknown`）。
 *
 * 但期望态迁移发生在**观测证据尚未重新评估**的时刻：期望态为 `disabled` 期间
 * 平台停止探测与心跳处理，观测态冻结在 `unknown`（I-8）。因此这里给出的缓存值
 * 是 `unknown`——真正的 `online` / `offline` 由 Health Evaluator 依据新证据刷新。
 */
export function runtimeStatusAfterTransition(target: DeploymentStatus): RuntimeStatus {
  if (target === "disabled" || target === "deleted") {
    return "disabled";
  }
  return "unknown";
}

/** 一次迁移的判定结果。 */
export interface DeploymentTransition {
  /** 该迁移是否被状态机允许。 */
  readonly allowed: boolean;
  /** 持久化的当前状态（原样回显，用于 `20012` 的 `current_state`）。 */
  readonly current_status: string;
  /** 尝试执行的动作。 */
  readonly attempted_action: DeploymentAction;
  /** 动作的目标态（即使迁移非法也给出意图）。 */
  readonly target_status: DeploymentStatus;
  /** 幂等命中：当前态已经是目标态，状态不变。 */
  readonly idempotent: boolean;
  /** 当前态下**可用的端点动作**（用于 `20012` 的 `allowed_actions`）。 */
  readonly allowed_actions: readonly DeploymentAction[];
}

/**
 * 当前态下**可用**的端点动作。
 *
 * 只有"目标态确实是某个动作的目标"才算可用——`enabled → deprecated` 是版本生命周期
 * 驱动的迁移（不是端点动作），所以不列进 `allowed_actions`。
 */
function availableActions(status: DeploymentStatus): readonly DeploymentAction[] {
  const reachable = DEPLOYMENT_TRANSITIONS[status];
  const actions = (Object.keys(DEPLOYMENT_ACTION_TARGET) as DeploymentAction[]).filter((action) =>
    reachable.includes(DEPLOYMENT_ACTION_TARGET[action]),
  );
  return actions;
}

/**
 * 判定一次期望态迁移是否合法。
 *
 * `current` 允许是任意字符串：库里理论上只可能出现六个合法取值（DDL 的 CHECK 保证），
 * 但领域层不能因为一条脏数据就崩溃——非法取值一律按"不可迁移"处理。
 */
export function resolveDeploymentTransition(
  current: string,
  action: DeploymentAction,
): DeploymentTransition {
  const target = DEPLOYMENT_ACTION_TARGET[action];

  if (!isDeploymentStatus(current)) {
    return {
      allowed: false,
      current_status: current,
      attempted_action: action,
      target_status: target,
      idempotent: false,
      allowed_actions: [],
    };
  }

  // 目标态 == 当前态 = **幂等命中**：请求成功、状态不变、不写审计。
  // 迁移表只约束"状态发生变化"的那一类，自反不在表里。
  const allowed = current === target || DEPLOYMENT_TRANSITIONS[current].includes(target);

  return {
    allowed,
    current_status: current,
    attempted_action: action,
    target_status: target,
    idempotent: allowed && current === target,
    allowed_actions: availableActions(current),
  };
}

/** 是否允许"启用"（含幂等命中：已是 `enabled` 也算允许）。 */
export function canEnable(status: string): boolean {
  return resolveDeploymentTransition(status, "enable").allowed;
}

/** 是否允许"禁用"（含幂等命中：已是 `disabled` 也算允许）。 */
export function canDisable(status: string): boolean {
  return resolveDeploymentTransition(status, "disable").allowed;
}

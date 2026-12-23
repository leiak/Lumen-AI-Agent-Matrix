/**
 * 派生态 `runtime_status`：合成与多实例聚合（领域内核，纯函数）。
 *
 * **契约依据**：`docs/domain/state-machines.md` §5（派生态的合成表，**唯一真源**）、
 * `docs/contracts/health-heartbeat.md` §8.1（观测态 → `runtime_status` 映射）、
 * §8.2（多实例聚合：最差值优先）、`docs/conflict-ledger.md` 的 **C-91**（合成表真源）
 * 与 **C-92**（期望态冻结）。
 *
 * ## 合成规则是"期望态优先"
 *
 * 期望态说"这个部署**该不该**对外服务"，观测态说"它**现在**能不能服务"。
 * 两者冲突时以期望态为准——一个被 `disable` 的部署哪怕心跳正常，也不对外服务。
 *
 * | 期望态                   | 观测态        | → `runtime_status` |
 * | ------------------------ | ------------- | ------------------ |
 * | `disabled` / `deleted`   | 任意          | `disabled`         |
 * | `draft` / `registering`  | 任意          | `unknown`          |
 * | `enabled` / `deprecated` | `healthy`     | `online`           |
 * | `enabled` / `deprecated` | `degraded`    | `degraded`         |
 * | `enabled` / `deprecated` | `unhealthy`   | `offline`          |
 * | `enabled` / `deprecated` | `unreachable` | `offline`          |
 * | `enabled` / `deprecated` | `unknown`     | `unknown`          |
 *
 * ## 为什么 `unhealthy` 与 `unreachable` 都映射成 `offline`
 *
 * 二者的区别保留在 `agent_instances.health_status` 里（告警分级与排障要看它），
 * 对外的粗粒度视图**不区分**——"业务不通"和"进程死了"对调用方是同一种失败。
 *
 * ## 多实例聚合：最差值优先（worst-wins）
 *
 * 一个部署可以对应多个 `agent_instances`（心跳契约 §8.2）。
 * 部署级观测态取**最差**的那个实例：任一实例 `unhealthy` / `unreachable`
 * → 部署不可用；全部 `healthy` → 部署健康。
 *
 * 严重度阶梯：`healthy` < `unknown` < `degraded` < `offline 层`。
 * `unhealthy` 与 `unreachable` **同级**（都是 offline 层），同级时优先
 * `unreachable`——进程不可达比"进程活着但业务不通"更硬，且该优先与输入顺序无关。
 *
 * 本文件是纯 TypeScript：不引 NestJS、不引数据库驱动（工程规范 ES-10）。
 */

import type { DeploymentStatus } from "./deployment-status";
import type { HealthStatus } from "./health-evaluator";

/** 派生态 `runtime_status` 的取值域（状态机 §5）。 */
export type RuntimeStatus = "online" | "degraded" | "offline" | "disabled" | "unknown";

/** 派生态的取值集合（用于守卫与闭集断言）。 */
export const RUNTIME_STATUSES: readonly RuntimeStatus[] = [
  "online",
  "degraded",
  "offline",
  "disabled",
  "unknown",
];

/**
 * 观测态的严重度阶梯（数值越大越差）。
 *
 * `unhealthy` 与 `unreachable` 同为 **3**（offline 层）——见文件头说明。
 */
const OBSERVED_SEVERITY: Readonly<Record<HealthStatus, number>> = {
  healthy: 0,
  unknown: 1,
  degraded: 2,
  unhealthy: 3,
  unreachable: 3,
};

/**
 * 合成派生态 `runtime_status`。
 *
 * @param expected_status 期望态（`agent_deployments.status`）。
 * @param observed_status 部署级观测态（多实例时先经 `aggregateInstanceHealth` 聚合）。
 */
export function deriveRuntimeStatus(
  expected_status: DeploymentStatus,
  observed_status: HealthStatus,
): RuntimeStatus {
  // 期望态优先：不该对外服务的部署，无论观测态如何都是 disabled。
  if (expected_status === "disabled" || expected_status === "deleted") {
    return "disabled";
  }

  // 还没到能对外服务的阶段：观测态再好看也没有意义。
  if (expected_status === "draft" || expected_status === "registering") {
    return "unknown";
  }

  // enabled / deprecated：由观测态决定。
  switch (observed_status) {
    case "healthy":
      return "online";
    case "degraded":
      return "degraded";
    case "unhealthy":
    case "unreachable":
      return "offline";
    case "unknown":
      return "unknown";
    default:
      return "unknown";
  }
}

/**
 * 多实例聚合（最差值优先）。
 *
 * 没有实例时返回 `unknown`——"一个实例都没有"不是"健康"，
 * 与裁决器规则 0 的取向一致（C-88："还不知道"不等于"确认正常"）。
 *
 * 结果**与输入顺序无关**：同级的 `unhealthy` / `unreachable` 里优先 `unreachable`。
 */
export function aggregateInstanceHealth(statuses: readonly HealthStatus[]): HealthStatus {
  // 没有任何实例时，`unknown` 是唯一诚实的取值（"一个实例都没有"不是"健康"）。
  if (statuses.length === 0) {
    return "unknown";
  }

  let worst = statuses[0] as HealthStatus;

  for (const status of statuses.slice(1)) {
    const severity = OBSERVED_SEVERITY[status];
    const worstSeverity = OBSERVED_SEVERITY[worst];

    if (severity > worstSeverity) {
      worst = status;
      continue;
    }

    // 同级时优先 unreachable（更硬的事实），但不能让已有的 unreachable 被 unhealthy 顶掉。
    if (severity === worstSeverity && status === "unreachable" && worst !== "unreachable") {
      worst = status;
    }
  }

  return worst;
}

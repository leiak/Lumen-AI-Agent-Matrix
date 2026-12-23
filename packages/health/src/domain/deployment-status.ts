/**
 * 部署**期望态**的闭集（领域内核，纯 TypeScript）。
 *
 * **契约依据**：`docs/domain/state-machines.md` §2（期望态）、
 * `docs/data/database-ddl.sql` 的 `agent_deployments.status` CHECK 约束、
 * `docs/conflict-ledger.md` 的 **C-05**（期望态 / 观测态二分）。
 *
 * ## 为什么这个闭集住在 `@agentvisor/health` 而不是 `apps/api`
 *
 * 期望态有**两个**消费者：
 *
 *   ① `apps/api` 的部署状态机（期望态迁移表）；
 *   ② **裁决器**——规则 -2（I-8 冻结）要判断"期望态是不是 `disabled` / `deleted`"，
 *      派生态派生要判断"期望态是不是 `draft` / `registering`"。
 *
 * 裁决器住在 `@agentvisor/health`（`apps/api` 与 `apps/worker-health` 共用），
 * 而 `apps/` 之间**禁止互相依赖**（ES-04）——所以闭集必须**下沉到包**，
 * 否则同一个六值闭集会被写两遍并各自漂移（C-05 的真源只有一个）。
 *
 * ## 单一真源
 *
 * 真源是 [状态机 §2](../../../docs/domain/state-machines.md) 与 DDL 的 CHECK 约束；
 * 本文件是它的**可执行副本**（与 `apps/api` 的状态机同款约定）。
 * `apps/api` 的 `deployment-state-machine.ts` 从这里 `import type`，
 * 因此两边**不可能**漂移——类型是同一份。
 */

/** 部署期望态的六个取值（与 DDL 的 CHECK 约束逐条对应）。 */
export type DeploymentStatus =
  "draft" | "registering" | "enabled" | "disabled" | "deprecated" | "deleted";

/**
 * 期望态的取值集合（用于守卫与闭集断言）。
 *
 * `apps/api` 的 `DEPLOYMENT_STATUSES` 由本数组派生，两边不会漂移。
 */
export const DEPLOYMENT_STATUSES: readonly DeploymentStatus[] = [
  "draft",
  "registering",
  "enabled",
  "disabled",
  "deprecated",
  "deleted",
];

/** 判断一个取值是不是合法的期望态。 */
export function isDeploymentStatus(value: unknown): value is DeploymentStatus {
  return typeof value === "string" && (DEPLOYMENT_STATUSES as readonly string[]).includes(value);
}

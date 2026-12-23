/**
 * `@agentvisor/health/domain` —— 观测态的**领域内核**（纯 TypeScript）。
 *
 * 本入口**不引** NestJS / ORM / HTTP 客户端 / 数据库驱动（工程规范 ES-10）：
 * 依赖方向永远是 `domain ← application ← infrastructure`，
 * 反向依赖一律禁止。
 *
 * 三个模块的职责：
 *
 * | 模块                 | 职责                                                       |
 * | -------------------- | ---------------------------------------------------------- |
 * | `deployment-status`  | 期望态的**闭集**（`draft` … `deleted`）——真源只有一份      |
 * | `health-evaluator`   | 裁决内核：证据 + 期望态 → 观测态（规则 -2 ~ 5）             |
 * | `runtime-status`     | 派生态：期望态 + 观测态 → `runtime_status`；多实例聚合      |
 */

export * from "./deployment-status";
export * from "./health-evaluator";
export * from "./runtime-status";

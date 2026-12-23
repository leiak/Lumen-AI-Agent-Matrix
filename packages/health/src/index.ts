/**
 * `@agentvisor/health` —— 观测态垂直切片（领域内核 + 应用层）。
 *
 * ## 这个包为什么存在
 *
 * 观测态有两个**进程**消费者：
 *
 *   ① `apps/api` —— 接收心跳 / 状态上报（**只写证据**，不改状态）；
 *   ② `apps/worker-health` —— 唯一的 Health Evaluator（**写**观测态与派生态）。
 *
 * `apps/` 之间**禁止互相依赖**（ES-04），而"同一份裁决逻辑"又不允许复制
 * （两份裁决器等于没有裁决器，C-08）——所以这段逻辑**下沉到包**。
 *
 * ## 分层
 *
 * ```text
 *   @agentvisor/health/domain          纯 TypeScript，无框架无 IO
 *   @agentvisor/health/application     端口（Port）与用例（Use Case）
 *   @agentvisor/health/infrastructure  PostgreSQL 实现（唯一出现 SQL 的地方）
 * ```
 *
 * 包根**只**导出 domain + application——纯调用方不会因此加载 `pg`。
 */

export * from "./domain";
export * from "./application";

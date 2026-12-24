/**
 * `@agentvisor/retention` —— 数据保留与清理切片（领域内核 + 应用层）。
 *
 * ## 这个包为什么存在
 *
 * 保留期清理是**一个进程**的职责（`apps/worker-cleanup`，生产上是 CronJob），
 * 但它的规则（保留期怎么取、清理哪几张表、审计写什么）**属于平台**，
 * 不属于任何一次运行。
 *
 * 规则下沉到包之后：
 *
 *   - 规则可以被**单独测**（不必起数据库）；
 *   - 清理语句的形态可以被**门禁逐条比对**（`tools/contract-check/check_retention.py`）；
 *   - 将来若增加第二种触发方式（不止 CronJob），
 *     规则不必复制第二份——两份规则迟早漂移。
 *
 * ## 分层
 *
 * ```text
 *   @agentvisor/retention/domain          纯 TypeScript，无框架无 IO
 *   @agentvisor/retention/application     端口（Port）与用例（Use Case）
 *   @agentvisor/retention/infrastructure  PostgreSQL 实现（唯一出现 SQL 的地方）
 * ```
 *
 * 包根**只**导出 domain + application——纯调用方不会因此加载 `pg`。
 */

export * from "./domain";
export * from "./application";

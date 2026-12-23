/**
 * `@agentvisor/health/infrastructure` —— 观测态的**基础设施层**（PostgreSQL 实现）。
 *
 * 本层是**唯一**允许出现 SQL 与 `pg` 的地方（ES-12）。
 * 它依赖 `application` 的端口——实现端口，不定义端口。
 *
 * 单独开一个入口（而不是从包根导出）是为了让**纯调用方**不必加载 `pg`：
 * `@agentvisor/health`（包根）只导出 domain + application，
 * 需要数据库实现的应用显式引 `@agentvisor/health/infrastructure`。
 */

export * from "./http-health-prober";
export * from "./postgres-agent-instance.repository";
export * from "./postgres-deployment-runtime.repository";
export * from "./postgres-health-evidence.repository";
export * from "./postgres-probe-target.repository";
export * from "./postgres-tenant-directory.repository";

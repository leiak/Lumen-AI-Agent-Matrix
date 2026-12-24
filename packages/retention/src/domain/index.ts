/**
 * `@agentvisor/retention/domain` —— 保留期清理的**领域层**（纯 TypeScript）。
 *
 * 本层**不含 SQL、不含 NestJS 装饰器、不含 IO**（工程规范 ES-10）。
 * 它只回答三个问题：
 *
 *   ① 保留期是多少天（`retention-policy.ts`）；
 *   ② 清理哪些表、各自按什么条件过期（`cleanup-target.ts`）；
 *   ③ 清理审计写什么（`retention-audit.ts`）。
 */

export * from "./cleanup-target";
export * from "./retention-audit";
export * from "./retention-policy";

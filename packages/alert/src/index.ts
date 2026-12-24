/**
 * `@agentvisor/alert` —— 告警的**共享领域逻辑**与评估用例。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` §1 ~ §13（R-01 ~ R-48）；
 *   - `docs/conflict-ledger.md` C-29 / C-30 / C-60 / C-118；
 *   - [ADR-0018](../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 14（共享逻辑落包）。
 *
 * ## 谁在用它
 *
 * | 使用方                | 用到的东西                                   |
 * | --------------------- | -------------------------------------------- |
 * | `apps/api`            | 能力模板表、规则语义校验、共享 SQL 片段常量   |
 * | `apps/worker-alert`   | 能力模板表、变量注入、去抖状态机、评估用例     |
 *
 * ## 分层
 *
 * | 出口              | 内容                                              |
 * | ----------------- | ------------------------------------------------- |
 * | `domain/`         | 纯 TypeScript：能力表、量纲校验、注入、状态机      |
 * | `application/`    | 评估用例、通知投递、端口定义                      |
 * | `infrastructure/` | 两张表的**共享 SQL 片段常量**                    |
 *
 * `domain/` 不引 NestJS、不引数据库驱动、不引 HTTP 客户端（工程规范 ES-10）。
 */

export * from "./domain/index";
export * from "./application/index";
export * from "./infrastructure/index";

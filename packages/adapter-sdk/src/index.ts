/**
 * `@agentvisor/adapter-sdk` —— **适配运行时切片**（`contract_mode=adapted`）。
 *
 * ## 分层与导出边界
 *
 * | 层              | 内容                                       | 导出方式                    |
 * | --------------- | ------------------------------------------ | --------------------------- |
 * | `src/domain`    | 契约类型、错误翻译表、能力闸门、超时、流式序列 | `@agentvisor/adapter-sdk/domain` |
 * | `src/application` | 注册表、执行服务、流服务、Adapter 基类     | `@agentvisor/adapter-sdk/application` |
 * | `src/infrastructure` | 出站 HTTP 客户端、参考 Profile 实现        | `@agentvisor/adapter-sdk/infrastructure` |
 *
 * **根导出（`.`）只含 domain + application**——纯调用方（只做包络校验、
 * 只注册 Profile 的进程）**不会**因此加载出站 HTTP 客户端与 Node 的
 * `fetch` 实现。需要具体 Profile 实现的进程显式引用 `/infrastructure`。
 *
 * ## 契约依据
 *
 * [适配器契约](../../docs/contracts/adapter-contract.md) §2（类型）、
 * §3（注册与对应）、§4（双模式差异）、§5（六类映射）、§6（错误翻译）、
 * §7（生命周期 / 超时 / 取消）。
 *
 * ## 方向性硬约束（C-53 / ADR-0007）
 *
 * **智能体 → 平台**方向允许 `HTTP 200 + 非 0 code`；Adapter 负责把它归一化成
 * 平台包络。**平台 → 智能体**方向不存在这条豁免——
 * "业务错误走 200"的豁免**只适用于智能体侧**。
 */

export * from "./domain";
export * from "./application";

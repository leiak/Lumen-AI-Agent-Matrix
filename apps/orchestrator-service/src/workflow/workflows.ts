/**
 * 编排工作流的**入口模块**（Temporal 的 `workflowsPath` 指向这里）。
 *
 * ## 这个文件为什么这么"空"
 *
 * Temporal 的 worker 加载工作流模块后，是这样找实现的：
 * `mod[workflowType]`——**按 workflow type 的字符串去取导出**。
 *
 * 也就是说：**导出名就是 workflow type**。
 * `agentvisor_orchestration__v1_0` 是一个合法的 JavaScript 标识符，
 * 所以它可以**直接**作为导出名。
 *
 * ## 为什么不用 `default` 兜底
 *
 * Temporal 的 worker 在找不到同名导出时会退到 `default`。
 * 那意味着**任何** workflow type 都能跑起同一个实现——
 * 拼错版本号的提交方不会得到"未注册"，而是悄悄跑起了 v1.0 的语义。
 * 这正是 ADR-0017 决策 2 要防的事（workflow type 是**钉死**语义的锚点），
 * 所以这里**故意不导出** `default`：拼错就是**找不到实现**，错误会立刻暴露。
 *
 * ## 契约依据
 *
 * [ADR-0017](../../../docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md)
 * 决策 2 第 5 ~ 7 条（命名规则固定为 `agentvisor_orchestration__v<major>_<minor>`）。
 *
 * 导出名的**集合**由 `workflow-registry.ts` 的守卫逐个核对——
 * 少一个（受支持的版本没有实现）、多一个（注册了平台不支持的版本）
 * 都会在 worker 启动时**炸掉**，而不是等到有人提交编排才发现。
 */

/**
 * `schema_version = "1.0"` 的实现。
 *
 * 导出名 = `deriveOrchestrationWorkflowType("1.0")` = `agentvisor_orchestration__v1_0`。
 */
export { orchestrationV1Workflow as agentvisor_orchestration__v1_0 } from "./orchestration-v1.workflow";

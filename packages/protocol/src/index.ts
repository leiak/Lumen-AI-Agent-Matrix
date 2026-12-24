/**
 * `@agentvisor/protocol` —— 契约层（依赖树最底层）。
 *
 * 这里是**唯一**允许被 `apps/` 与 `packages/` 共同依赖的包（工程规范 ES-14）。
 * 它只承载"契约"：包络、错误码常量、Manifest Schema 类型投影、
 * 编排工作流的入参形状。
 * 它**不依赖**任何其他包，也不含任何进程入口（工程规范 ES-02）。
 *
 * 零依赖还有一层**打包**上的好处：Temporal 的 workflow 代码跑在受限沙箱里，
 * 沙箱只认 Temporal 白名单里的模块——`protocol` 打进 workflow bundle
 * 只有它自己，不会拖进任何 Node 内建模块。
 */

export * from "./canonical-json";
export * from "./envelope";
export * from "./error-codes";
export * from "./ids";
export * from "./orchestration";
export * from "./orchestration-workflow-input";
export * from "./platform-error";
export * from "./generated/manifest-schema";
export * from "./generated/orchestration-schema";

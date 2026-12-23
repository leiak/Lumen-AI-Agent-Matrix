/**
 * `@agentvisor/protocol` —— 契约层（依赖树最底层）。
 *
 * 这里是**唯一**允许被 `apps/` 与 `packages/` 共同依赖的包（工程规范 ES-14）。
 * 它只承载"契约"：包络、错误码常量、Manifest Schema 类型投影。
 * 它**不依赖**任何其他包，也不含任何进程入口（工程规范 ES-02）。
 */

export * from "./envelope";
export * from "./error-codes";
export * from "./ids";
export * from "./platform-error";
export * from "./generated/manifest-schema";

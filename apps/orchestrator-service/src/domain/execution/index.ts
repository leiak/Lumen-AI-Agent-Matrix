/**
 * 编排**执行模型**（`apps/orchestrator-service` 私有领域层）。
 *
 * 装的是"语义"：给定一份 DSL 和三个端口，算出哪个节点在什么时候跑、
 * 跑完点亮哪条边、失败了算什么。
 *
 * 这里是 app 内部的领域层（ES-10 纯 TS、ES-11 无业务分支、ES-12 不碰外部系统），
 * **不是**一个公共包——理由见 `execution-types.ts` 的文件头。
 */

export * from "./execution-types";
export * from "./execution-graph";
export * from "./execution";

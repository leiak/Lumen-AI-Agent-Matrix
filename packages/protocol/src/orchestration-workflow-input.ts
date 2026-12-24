/**
 * 编排工作流的**入参**（提交方与执行方共享的那份形状）。
 *
 * 契约依据：`docs/adr/0004-temporal-as-orchestration-engine.md`（提交即返回）、
 * `docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md` 决策 5
 * （同一 workflow type 的判定逻辑必须与历史重放一致）。
 *
 * ## 为什么入参住在 **`protocol`** 而不是 `packages/orchestration`
 *
 * 这份形状有**两个进程**要对齐：
 *
 *   - `apps/api` —— 提交时构造它；
 *   - `apps/orchestrator-service` —— 执行时读它。
 *
 * ES-04 禁止 `apps/` 互相 import，所以形状只能落在 `packages/`。
 * 而它**必须**落在 `protocol`：执行方（Temporal workflow）跑在一个**受限沙箱**里，
 * 沙箱只认 Temporal 白名单里的模块——`packages/orchestration` 的出口带着 JSON Schema
 * 校验用的 `ajv`，`ajv` 的模块级代码依赖 Node 的 `module`，
 * 把它打进 workflow bundle 会让沙箱在**加载时**就炸。
 *
 * `protocol` 是**零依赖**的契约层，打进 bundle 只有它自己——干净且确定。
 *
 * ## 为什么 **DSL 快照**要进工作流入参
 *
 * Temporal 重放时读的是**事件历史**，不是今天的数据库。
 * 如果 worker 回头查库拿 DSL，它拿到的是**当前**的 DSL——
 * 而 DSL 一旦被替换（O-07 允许新建版本），历史重放就会分歧。
 *
 * 因此入参里带一份**提交时刻的 DSL 快照**：重放只需要入参。
 */

import type { OrchestrationDsl } from "./generated/orchestration-schema";

/** 编排工作流的入参。 */
export interface OrchestrationWorkflowInput {
  /** 平台侧执行态镜像记录 id（`exec_` + 26 位 ULID）。 */
  readonly execution_id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  readonly environment_id: string;
  readonly orchestration_id: string;
  /** 提交时刻的 DSL 快照。 */
  readonly dsl: OrchestrationDsl;
  /** 业务入参（`run` 请求体的 `inputs`）。 */
  readonly inputs: Record<string, unknown>;
  /** 链路 id（贯穿调用链，C-09）。 */
  readonly trace_id: string;
}

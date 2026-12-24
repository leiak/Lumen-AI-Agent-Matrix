/**
 * 编排**执行模型**的类型与端口（纯 TypeScript，无 IO —— ES-10）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §2（8 种节点）、§3（边与表达式方言）、
 * §4（并行与聚合）、§7（执行态镜像）；`docs/adr/0004-temporal-as-orchestration-engine.md`
 * （平台不自研 DAG 引擎，执行由 Temporal 承载）。
 *
 * ## 为什么它住在 **app** 而不是 `packages/`
 *
 * 执行模型只有**一个消费者**：执行编排的 worker。ES-14 要求"新增公共工具包必须先
 * 论证不能放进已有包"——而这里的结论是相反方向：**它不属于任何公共包**。
 *
 * 更硬的一条理由是**打包**：Temporal 的 workflow 代码跑在一个**受限沙箱**里，
 * 沙箱只认 Temporal 白名单里的模块。`packages/orchestration` 的出口（barrel）
 * 里带着 JSON Schema 校验用的 `ajv`——`ajv` 的模块级代码依赖 Node 的 `module`，
 * 把它打进 workflow bundle 会让沙箱在加载时就炸。
 *
 * 所以这里**只依赖 `@agentvisor/protocol`**（生成物 + 常量，**零依赖**），
 * DSL 的类型全部从它的生成物投影派生。这样 workflow bundle 里只有协议层，
 * 干净且确定。
 *
 * ## 它**不是**一个调度器
 *
 * 它是**语义**：给定一份 DSL 和三个端口，算出"哪个节点在什么时候跑、
 * 跑完把哪条边点亮、失败了算什么"。
 *
 * 时间、并发、重试、持久化**都不在这里**：
 *
 *   - 时间由调用方注入（`options.now`）；
 *   - 并发由"同一批（wave）内的节点一起 `Promise.all`"表达；
 *   - 重试在节点执行器内部（节点级 `retry` 是能力调用的属性，不是图的属性）；
 *   - 持久化由 Temporal 的事件历史负责。
 *
 * 把它做成纯函数，是因为**重放必须一致**（ADR-0017 决策 5）：
 * 同一份 DSL 跑两次，节点顺序、点亮哪些边、失败在哪一步，必须完全一样。
 * 任何"读当前时间""看数据库当前状态"的逻辑都会让重放分歧。
 */

import type {
  OrchestrationDsl,
  OrchestrationDslEdgesItem,
  OrchestrationDslNodesItem,
} from "@agentvisor/protocol";

/** 整份 DSL 文档（生成物的机械投影）。 */
export type OrchestrationDocument = OrchestrationDsl;

/**
 * 节点（生成物的宽投影）。
 *
 * 这里**不**收窄成判别联合：判别联合住在 `packages/orchestration`，
 * 而本文件必须只依赖 `@agentvisor/protocol`（见文件头的「打包」一节）。
 * 宽投影的 `type` 本身**就是**联合字面量，按 `type` 分派时行为与判别联合一致，
 * 差别只在于"字段全是可选"这一点——而执行模型本来就按可选处理。
 */
export type OrchestrationNode = OrchestrationDslNodesItem;

/** 边（生成物的机械投影）。 */
export type OrchestrationEdge = OrchestrationDslEdgesItem;

/** 节点状态。 */
export type OrchestrationNodeStatus =
  "pending" | "running" | "succeeded" | "failed" | "skipped" | "canceled";

/**
 * 执行态（DDL `orchestration_executions.status` 的 CHECK 闭集）。
 *
 * 它**不是**节点状态：节点状态描述"图里的一个节点怎么样"，
 * 执行态描述"**整次**执行怎么样"。一次执行可以 `completed`
 * 而其中某个节点 `skipped`。
 *
 * ## 为什么住在**领域层**
 *
 * 这份形状被**三处**用到：执行模型（`buildResult` 产出的终态）、
 * 执行态镜像的**端口**、Activity 的**入参**。
 * 三处各写一份必然漂移——改了一处另两处不知道，
 * 而 TS 的结构化类型**不会**报这种错。所以它只有一份，
 * 住在谁都够得着、又没有依赖的地方。
 */
export type OrchestrationExecutionStatus =
  "running" | "completed" | "failed" | "canceled" | "timeout";

/** 单个节点的执行态（写进 `orchestration_executions.node_states`）。 */
export interface OrchestrationNodeState {
  readonly node_id: string;
  readonly status: OrchestrationNodeStatus;
  readonly started_at?: string;
  readonly finished_at?: string;
  readonly error_code?: number;
}

/** 求值作用域。 */
export interface OrchestrationScope {
  /** 入口参数（`run` 请求体的 `inputs`）。 */
  readonly inputs: Record<string, unknown>;
  /** 编排级变量（DSL 的 `variables`）。 */
  readonly variables: Record<string, unknown>;
  /** 已完成节点的输出（`nodes.<id>.output`）。 */
  readonly nodes: Readonly<Record<string, { readonly output: unknown }>>;
  /** 当前节点自己的原始产出（`result.<key>`）。 */
  readonly result?: unknown;
  /**
   * **当前值**（jq `select(.x)` 里的那个 `.`）。
   *
   * `select` 的条件是在数组的**每个元素**上求值的，
   * 没有"当前值"这个根就无法表达"筛出所有 `approved` 为真的项"。
   */
  readonly current?: unknown;
}

/** 一个节点的执行结论。 */
export interface OrchestrationNodeOutcome {
  readonly status: "succeeded" | "skipped" | "failed";
  readonly output?: unknown;
  readonly error_code?: number;
  readonly error_message?: string;
}

/**
 * 表达式求值器端口。
 *
 * 契约 §3.3：表达式的**语法与求值由执行引擎负责**——
 * 所以这个端口的实现住在 worker 侧（`src/domain/expressions/`），
 * 而不是 `packages/orchestration`（那里只做**静态**可解析性检查，C-121）。
 */
export interface OrchestrationEvaluator {
  /** 求值一个条件表达式（`{{ }}` 包裹可有可无）。 */
  evaluate(expression: string, scope: OrchestrationScope): Promise<unknown>;
  /** 渲染一段文本（`{{ }}` 插值）。 */
  render(text: string, scope: OrchestrationScope): Promise<unknown>;
  /**
   * 执行一个 `transform` 算子。
   *
   * @param document 变换的**数据源**——该节点**前驱**的输出
   *   （没有前驱时是入口参数）。
   */
  applyTransform(
    node: OrchestrationNode,
    scope: OrchestrationScope,
    document: unknown,
  ): Promise<unknown>;
}

/** 一次节点执行所需的全部输入。 */
export interface OrchestrationNodeExecution {
  readonly node: OrchestrationNode;
  readonly scope: OrchestrationScope;
  /** 已按 `input_map` 组装好的节点入参。 */
  readonly inputs: Record<string, unknown>;
}

/** 节点执行器端口（有副作用的节点走这里）。 */
export interface OrchestrationNodeExecutor {
  execute(execution: OrchestrationNodeExecution): Promise<OrchestrationNodeOutcome>;
}

/** 执行态观察者端口（把节点状态推给外部，落进执行态镜像）。 */
export interface OrchestrationExecutionObserver {
  publish(states: readonly OrchestrationNodeState[]): Promise<void>;
}

/** 一次执行的结论。 */
export interface OrchestrationRunResult {
  readonly status: "completed" | "failed";
  readonly outputs: Record<string, unknown>;
  readonly node_states: readonly OrchestrationNodeState[];
  readonly error_code?: number;
  readonly error_message?: string;
}

/** 执行的可调参数。 */
export interface OrchestrationRunOptions {
  /** 取当前时刻（默认 `new Date().toISOString()`；workflow 里注入确定性的时钟）。 */
  readonly now?: () => string;
  /** 执行态观察者。 */
  readonly observer?: OrchestrationExecutionObserver;
}

/** 执行所需的全部端口。 */
export interface OrchestrationPorts {
  readonly evaluator: OrchestrationEvaluator;
  readonly executor: OrchestrationNodeExecutor;
}

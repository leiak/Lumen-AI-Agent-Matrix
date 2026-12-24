/**
 * 编排 Activity 的**入参 / 出参形状**（纯类型，**零运行时依赖**）。
 *
 * ## 为什么这些形状单独一个文件
 *
 * Temporal 的 workflow 代码跑在一个**受限沙箱**里：沙箱只认白名单里的模块，
 * 任何 Node 内建模块（`pg`、`fs`、`module`…）都会让 worker 在**加载时**就炸。
 *
 * workflow 侧要用 Activity 的**类型**（`proxyActivities` 的泛型），
 * 但 Activity 的**实现**要查库、要发 HTTP——它俩不能进同一个模块图。
 *
 * 所以：形状住在**这个纯类型文件**里，实现住在 `orchestration-activities.ts`。
 * workflow 只 import 这个文件（且是 `import type`），bundle 里因此**只有类型**——
 * 即使某天有人把 `import type` 写成了值 import，拖进来的也只是一个空模块。
 */

/**
 * 一次编排执行的**作用域**。
 *
 * 每个 Activity 都带它——Activity 是**平台自己**发起的调用，没有 HTTP 请求
 * 可继承上下文，所以作用域必须**显式**随入参传进来。
 */
export interface OrchestrationActivityScope {
  readonly tenant_id: string;
  readonly project_id: string;
  readonly environment_id: string;
  readonly orchestration_id: string;
  readonly execution_id: string;
  readonly trace_id: string;
}

/** `agent` 节点调用的入参。 */
export interface RunAgentNodeInput extends OrchestrationActivityScope {
  readonly node_id: string;
  readonly agent_name: string;
  /** DSL 显式指定智能体时走**钉死**路由（不走灰度）。 */
  readonly agent_id?: string;
  /** DSL 显式指定版本时走**钉死**路由。 */
  readonly version?: string;
  readonly capability: string;
  readonly input: Record<string, unknown>;
  /** 危险能力必须显式放行（编排契约 §2.1）。 */
  readonly allow_dangerous: boolean;
  /** 节点自身的超时（毫秒）。 */
  readonly timeout_ms?: number;
}

/** `agent` 节点调用的结论。 */
export interface RunAgentNodeResult {
  readonly status: "succeeded" | "failed";
  readonly output?: unknown;
  readonly error_code?: number;
  readonly error_message?: string;
}

/** 节点态回写的入参。 */
export interface WriteExecutionStateInput extends OrchestrationActivityScope {
  readonly node_states: readonly OrchestrationNodeState[];
}

/** 终态回写的入参。 */
export interface FinishExecutionInput extends OrchestrationActivityScope {
  readonly status: OrchestrationExecutionStatus;
  readonly outputs?: Record<string, unknown>;
  readonly error_code?: number;
  readonly error_message?: string;
  readonly node_states: readonly OrchestrationNodeState[];
  readonly finished_at: string;
}

/** 建行（幂等确保镜像行存在）的入参。 */
export interface BeginExecutionInput extends OrchestrationActivityScope {
  /** 子工作流自己的 Temporal 运行 ID。 */
  readonly temporal_run_id: string;
  readonly inputs: Record<string, unknown>;
  readonly started_at: string;
}

/** 加载子编排的入参。 */
export interface PrepareSubflowInput extends OrchestrationActivityScope {
  /** 被引用的编排名。 */
  readonly name: string;
}

/** 加载子编排的结论。 */
export interface PrepareSubflowResult {
  /** 编排是否存在。 */
  readonly found: boolean;
  /** 被引用编排的 id。 */
  readonly orchestration_id?: string;
  /** 被引用编排的业务版本。 */
  readonly version?: string;
  /** 被引用编排的 DSL 规范版本（决定子工作流的 workflow type）。 */
  readonly schema_version?: string;
  /** 被引用编排的 DSL 快照。 */
  readonly dsl?: unknown;
  /** 子执行的镜像行 id（`exec_` + 26 位 ULID）。 */
  readonly execution_id?: string;
}

/**
 * 执行态与节点态的**真源**在领域层（`../domain/execution`）。
 *
 * 这里**再导出**一次，是为了让"Activity 的入参形状"能在一个文件里读完，
 * 而调用方不必跨层找。领域层是**纯 TS**（ES-10），进 workflow bundle 无害。
 */
export type { OrchestrationExecutionStatus, OrchestrationNodeState } from "../domain/execution";

import type { OrchestrationExecutionStatus, OrchestrationNodeState } from "../domain/execution";

/**
 * 编排 Activity 的**集合**。
 *
 * Workflow 侧用 `proxyActivities<typeof activities>()` 拿到强类型的代理，
 * 因此这个接口的形状**就是** workflow 能调用的面。
 */
export interface OrchestrationActivities {
  /** 执行一个 `agent` 节点的能力调用。 */
  runAgentNode(input: RunAgentNodeInput): Promise<RunAgentNodeResult>;
  /** 回写节点态（全量覆盖）。 */
  writeExecutionState(input: WriteExecutionStateInput): Promise<boolean>;
  /** 回写终态。 */
  finishExecution(input: FinishExecutionInput): Promise<boolean>;
  /** 幂等确保镜像行存在。 */
  beginExecution(input: BeginExecutionInput): Promise<void>;
  /** 加载子编排的定义并为它预备一条执行记录。 */
  prepareSubflow(input: PrepareSubflowInput): Promise<PrepareSubflowResult>;
}

/**
 * 能力调用那一个 Activity（**关掉**引擎级重试）。
 *
 * 单独拆一个接口不是为了好看，而是为了让"这一组不重试、那一组重试"
 * 在**类型上**就分开——见 `orchestration-v1.workflow.ts` 的
 * 「Activity 层的重试是关掉的」一节。
 */
export type OrchestrationAgentActivities = Pick<OrchestrationActivities, "runAgentNode">;

/** 执行态镜像那三个 Activity（幂等，可以重试）。 */
export type OrchestrationMirrorActivities = Pick<
  OrchestrationActivities,
  "beginExecution" | "writeExecutionState" | "finishExecution"
>;

/** 子编排加载那一个 Activity（只读，可以重试）。 */
export type OrchestrationSubflowActivities = Pick<OrchestrationActivities, "prepareSubflow">;

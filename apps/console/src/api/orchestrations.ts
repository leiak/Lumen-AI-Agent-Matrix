/**
 * 编排定义与编排执行（V-09 / V-09b）。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `Orchestration` / `OrchestrationRun` /
 * `OrchestrationExecution` schema 与 `listOrchestrations` / `getOrchestration` /
 * `validateOrchestration` / `runOrchestration` / `listOrchestrationExecutions`
 * 端点；`docs/platform/console-views.md` §11（视图定义）。
 *
 * ## 三条贯穿全部端点的规则
 *
 * ① **平台不是执行引擎**（CV-27 / ADR-0014、ADR-0004）。`data.status` 是
 *    **Temporal 执行态的镜像**，不是平台自己的状态机。所以控制台**没有**
 *    "重试执行"按钮——重试由 Temporal 侧或上游触发，平台不暴露它的内部操作 API。
 * ② **`node_states[]` 必须容错渲染**（CV-28）。它是一个**具名数组**，但元素
 *    可能缺 `node_id`、缺时间。缺 `node_id` 的节点显示"未知节点"，缺时间的节点
 *    不参与时序排布——**绝不能**因为一条异常就把整个数组丢掉。
 * ③ **枚举闭集来自契约**（CV-48）。三个状态闭集逐字取自契约的 `enum`，
 *    并由 `docs/platform/_check_console_coverage.py` 的 CE-1 ~ CE-3 断言守着。
 */
import type { ApiClient } from "./client";
import type { Page } from "./page";

/** 编排的**期望态**（契约 `Orchestration.status`）。 */
export const ORCHESTRATION_STATUSES = ["draft", "active", "disabled", "archived"] as const;

export type OrchestrationStatus = (typeof ORCHESTRATION_STATUSES)[number];

/** 编排执行的镜像状态（契约 `OrchestrationExecution.status`）。 */
export const ORCHESTRATION_EXECUTION_STATUSES = [
  "running",
  "completed",
  "failed",
  "canceled",
  "timeout",
] as const;

export type OrchestrationExecutionStatus = (typeof ORCHESTRATION_EXECUTION_STATUSES)[number];

/** 执行态镜像里单个节点的**状态**（契约 `OrchestrationExecution.node_states[].status`）。 */
export const NODE_STATE_STATUSES = [
  "pending",
  "running",
  "succeeded",
  "failed",
  "skipped",
  "canceled",
] as const;

export type NodeStateStatus = (typeof NODE_STATE_STATUSES)[number];

/**
 * 编排 DSL 文档（**宽松类型**）。
 *
 * 契约真源是 `docs/contracts/orchestration.schema.json`，但控制台**只读**地
 * 渲染它，且必须**容错**（CV-08）：服务端返回的 DSL 缺 `nodes` / `edges` 时，
 * 列表页不能因为取长度而白屏。
 *
 * 所以这里按"至少含哪些键"的宽松类型处理——与 `JsonTree` 对自由形状数据的
 * 处理方式一致（CV-03 / CV-08）。
 */
export interface OrchestrationDslDocument {
  readonly schema_version?: string;
  readonly name?: string;
  readonly nodes?: readonly unknown[];
  readonly edges?: readonly unknown[];
  readonly [key: string]: unknown;
}

/** 编排定义。 */
export interface Orchestration {
  readonly id: string;
  readonly project_id?: string;
  readonly environment_id: string;
  readonly name: string;
  readonly version: string;
  readonly dsl?: OrchestrationDslDocument;
  readonly status: OrchestrationStatus;
  readonly created_at?: string;
  readonly updated_at?: string;
}

/**
 * 执行态镜像里的**一个节点**（CV-28：宽松类型）。
 *
 * 契约里 `node_id` / `status` 是必填，但镜像是 worker 回写的——
 * 历史数据里存在缺字段的记录。字段全部声明为可选，渲染时逐个兜底。
 */
export interface OrchestrationNodeState {
  readonly node_id?: string;
  readonly status?: NodeStateStatus;
  readonly started_at?: string;
  readonly finished_at?: string;
  readonly error_code?: number;
}

/** 一次编排执行的镜像记录。 */
export interface OrchestrationExecution {
  readonly id: string;
  readonly orchestration_id: string;
  readonly temporal_run_id?: string;
  /** Temporal 执行态的**镜像**（CV-27）。 */
  readonly status: OrchestrationExecutionStatus;
  readonly trace_id?: string;
  readonly inputs?: Readonly<Record<string, unknown>>;
  readonly outputs?: Readonly<Record<string, unknown>>;
  readonly error_code?: number;
  readonly error_message?: string;
  readonly node_states?: readonly OrchestrationNodeState[];
  readonly started_at: string;
  readonly finished_at?: string;
}

/** 提交执行的响应（契约 `OrchestrationRun`）。 */
export interface OrchestrationRun {
  readonly workflow_id: string;
  readonly run_id: string;
  readonly execution_id: string;
}

/** 校验结果里的一条错误（编排契约 §8.1）。 */
export interface OrchestrationValidationError {
  readonly rule_id?: string;
  readonly node_id?: string;
  readonly message: string;
}

/** 校验端点的 `data`（编排契约 §8.1）。 */
export interface OrchestrationValidation {
  readonly valid: boolean;
  readonly errors?: readonly OrchestrationValidationError[];
}

/** 提交执行的请求体（编排契约 §8.2）。 */
export interface OrchestrationRunInput {
  readonly inputs?: Readonly<Record<string, unknown>>;
  /** 幂等键：带同一个键重复提交只会产生**一次**执行（服务端回放首次结果）。 */
  readonly idempotency_key?: string;
}

/** 列出项目下的编排定义。 */
export async function listOrchestrations(
  client: ApiClient,
  projectId: string,
  query: { page?: number; page_size?: number } = {},
  signal?: AbortSignal,
): Promise<Page<Orchestration>> {
  return client.request<Page<Orchestration>>(`/v1/projects/${projectId}/orchestrations`, {
    query: { ...query },
    signal,
  });
}

/** 读一条编排定义。 */
export async function getOrchestration(
  client: ApiClient,
  projectId: string,
  orchestrationId: string,
  signal?: AbortSignal,
): Promise<Orchestration> {
  return client.request<Orchestration>(
    `/v1/projects/${projectId}/orchestrations/${orchestrationId}`,
    { signal },
  );
}

/**
 * 校验编排的 DSL（**纯只读**：不落库、不改编排、不写审计）。
 *
 * 请求体可选：携带 `dsl` 时按**草稿**校验，缺省时校验**已保存**的编排。
 * 控制台这里校验的是已保存的那一份，所以**不传请求体**。
 */
export async function validateOrchestration(
  client: ApiClient,
  projectId: string,
  orchestrationId: string,
): Promise<OrchestrationValidation> {
  return client.request<OrchestrationValidation>(
    `/v1/projects/${projectId}/orchestrations/${orchestrationId}/validate`,
    { method: "POST" },
  );
}

/**
 * 提交一次编排执行。
 *
 * 端点返回 `202`——"已提交"**不等于**"已完成"。平台只把 workflow 交给 Temporal，
 * 执行态要去执行记录里读（CV-27）。
 */
export async function runOrchestration(
  client: ApiClient,
  projectId: string,
  orchestrationId: string,
  body: OrchestrationRunInput = {},
): Promise<OrchestrationRun> {
  return client.request<OrchestrationRun>(
    `/v1/projects/${projectId}/orchestrations/${orchestrationId}/run`,
    { method: "POST", body },
  );
}

/** 列出编排的执行记录与执行态镜像。 */
export async function listOrchestrationExecutions(
  client: ApiClient,
  projectId: string,
  orchestrationId: string,
  query: { page?: number; page_size?: number } = {},
  signal?: AbortSignal,
): Promise<Page<OrchestrationExecution>> {
  return client.request<Page<OrchestrationExecution>>(
    `/v1/projects/${projectId}/orchestrations/${orchestrationId}/executions`,
    { query: { ...query }, signal },
  );
}

/**
 * DSL 摘要：节点数 / 边数。
 *
 * 只做**计数**——不解析 DSL 的语义（节点类型、边的方向都不是控制台该管的事）。
 * 缺 `nodes` / `edges` 时返回 `undefined`，由呈现层显示 `—`（CV-06 / CV-08）：
 * "没有节点"与"没告诉我有多少节点"是两件事。
 */
export function dslCounts(dsl: OrchestrationDslDocument | undefined): {
  readonly nodes: number | undefined;
  readonly edges: number | undefined;
} {
  return {
    nodes: Array.isArray(dsl?.nodes) ? dsl.nodes.length : undefined,
    edges: Array.isArray(dsl?.edges) ? dsl.edges.length : undefined,
  };
}

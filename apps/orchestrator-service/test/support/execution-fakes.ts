/**
 * 编排执行模型的**假端口**（求值器 / 节点执行器）与造 DSL 的小工具。
 *
 * ## 为什么单独放一个 support 文件
 *
 * 执行模型的用例要反复搭三样东西：一份 DSL、一套可控的求值器、
 * 一套可控的节点执行器。它们在 `execution-model.test.ts`、
 * `execution-model-parallel.test.ts`、`orchestration-v1.workflow.test.ts`
 * 里都一样——复制三份会让"这个用例到底测的是执行模型还是假实现"变得难读，
 * 所以集中到一处，让用例文件只留下**语义**。
 *
 * ## 假的边界在哪
 *
 * 假求值器只认三样东西：字面量 `true` / `false`、点路径（`nodes.a.output.id`）、
 * 以及 `{{ }}` 包裹的插值。**表达式方言本身**（jq / jsonpath / 模板）
 * 不在这里测——那是 `src/domain/expressions/` 的事。
 */

import type {
  OrchestrationDocument,
  OrchestrationEvaluator,
  OrchestrationNode,
  OrchestrationNodeExecutor,
  OrchestrationNodeOutcome,
  OrchestrationScope,
} from "../../src/domain/execution";

/** 求值器的可控行为（三处都可单独覆盖）。 */
export interface FakeEvaluatorOptions {
  readonly evaluate?: (expression: string, scope: OrchestrationScope) => unknown;
  readonly render?: (text: string, scope: OrchestrationScope) => unknown;
  readonly applyTransform?: (
    node: OrchestrationNode,
    scope: OrchestrationScope,
    document: unknown,
  ) => unknown;
}

/** 节点执行器的可控行为。 */
export interface FakeExecutorOptions {
  readonly execute?: (
    node: OrchestrationNode,
    inputs: Record<string, unknown>,
  ) => OrchestrationNodeOutcome | Promise<OrchestrationNodeOutcome>;
}

/** 假端口的可控行为（求值器与执行器各一组）。 */
export interface FakePortsOptions {
  readonly evaluator?: FakeEvaluatorOptions;
  readonly executor?: FakeExecutorOptions;
}

/** 假端口 + 全部调用记录（断言"谁被调用了、调用了几次"）。 */
export interface FakePorts {
  readonly evaluator: OrchestrationEvaluator;
  readonly executor: OrchestrationNodeExecutor;
  /** 被求值的表达式（按调用顺序）。 */
  readonly evaluated: string[];
  /** 被渲染的文本（按调用顺序）。 */
  readonly rendered: string[];
  /** 变换节点拿到的**数据源**（按调用顺序）。 */
  readonly transformed: unknown[];
  /** 被执行器跑过的节点 id（按调用顺序）。 */
  readonly executed: string[];
  /** 被执行器跑过的节点的入参（按调用顺序）。 */
  readonly executedInputs: Record<string, unknown>[];
}

/** 去掉 `{{ }}` 包裹（可能有、可能没有）。 */
function strip(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith("{{") && trimmed.endsWith("}}")) {
    return trimmed.slice(2, -2).trim();
  }
  return trimmed;
}

/** 按 `a.b.c` 取值。 */
export function resolvePath(path: string, scope: OrchestrationScope): unknown {
  const parts = path.split(".").filter((part) => part.length > 0);
  let current: unknown = scope;
  for (const part of parts) {
    if (current === null || typeof current !== "object") {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/** 默认求值：字面量 → 点路径。 */
function defaultEvaluate(expression: string, scope: OrchestrationScope): unknown {
  const inner = strip(expression);
  if (inner === "true") {
    return true;
  }
  if (inner === "false") {
    return false;
  }
  return resolvePath(inner, scope);
}

/** 默认渲染：`{{ 路径 }}` → 路径的值；否则原样返回。 */
function defaultRender(text: string, scope: OrchestrationScope): unknown {
  const inner = strip(text);
  if (inner !== text.trim()) {
    return resolvePath(inner, scope);
  }
  return text;
}

/** 造一套假端口。 */
export function fakePorts(options: FakePortsOptions = {}): FakePorts {
  const evaluatorOptions = options.evaluator ?? {};
  const executorOptions = options.executor ?? {};
  const evaluated: string[] = [];
  const rendered: string[] = [];
  const transformed: unknown[] = [];
  const executed: string[] = [];
  const executedInputs: Record<string, unknown>[] = [];

  const evaluator: OrchestrationEvaluator = {
    async evaluate(expression: string, scope: OrchestrationScope): Promise<unknown> {
      evaluated.push(expression);
      if (evaluatorOptions.evaluate !== undefined) {
        return evaluatorOptions.evaluate(expression, scope);
      }
      return defaultEvaluate(expression, scope);
    },
    async render(text: string, scope: OrchestrationScope): Promise<unknown> {
      rendered.push(text);
      if (evaluatorOptions.render !== undefined) {
        return evaluatorOptions.render(text, scope);
      }
      return defaultRender(text, scope);
    },
    async applyTransform(
      node: OrchestrationNode,
      scope: OrchestrationScope,
      document: unknown,
    ): Promise<unknown> {
      transformed.push(document);
      if (evaluatorOptions.applyTransform !== undefined) {
        return evaluatorOptions.applyTransform(node, scope, document);
      }
      return document;
    },
  };

  const executor: OrchestrationNodeExecutor = {
    async execute(execution): Promise<OrchestrationNodeOutcome> {
      executed.push(execution.node.id);
      executedInputs.push(execution.inputs);
      if (executorOptions.execute !== undefined) {
        return executorOptions.execute(execution.node, execution.inputs);
      }
      return { status: "succeeded", output: { id: execution.node.id } };
    },
  };

  return { evaluator, executor, evaluated, rendered, transformed, executed, executedInputs };
}

/** 造一份最小 DSL（节点与边都是宽投影，用 `unknown` 传入再断言类型）。 */
export function doc(
  nodes: readonly unknown[],
  edges: readonly unknown[] = [],
): OrchestrationDocument {
  return {
    schema_version: "1.0",
    name: "test",
    nodes: nodes as OrchestrationDocument["nodes"],
    edges: edges as OrchestrationDocument["edges"],
  };
}

/** 一个最小可用的 `agent` 节点。 */
export function agentNode(id: string, extra: Partial<OrchestrationNode> = {}): OrchestrationNode {
  return {
    id,
    type: "agent",
    agent: { agent_name: "demo", capability: "run" },
    ...extra,
  };
}

/** 一个 `condition` 节点。 */
export function conditionNode(
  id: string,
  extra: Partial<OrchestrationNode> = {},
): OrchestrationNode {
  return { id, type: "condition", ...extra };
}

/** 一个 `transform` 节点。 */
export function transformNode(
  id: string,
  extra: Partial<OrchestrationNode> = {},
): OrchestrationNode {
  return { id, type: "transform", ...extra };
}

/** 一个 `end` 节点。 */
export function endNode(id: string, extra: Partial<OrchestrationNode> = {}): OrchestrationNode {
  return { id, type: "end", ...extra };
}

/** 一个 `parallel` 节点。 */
export function parallelNode(
  id: string,
  extra: Partial<OrchestrationNode> = {},
): OrchestrationNode {
  return { id, type: "parallel", ...extra };
}

/** 一个 `subflow` 节点（子编排有自己的 `input_map`）。 */
export function subflowNode(id: string, extra: Partial<OrchestrationNode> = {}): OrchestrationNode {
  return {
    id,
    type: "subflow",
    subflow: { name: "child-flow" },
    ...extra,
  };
}

/** 取某个节点的执行态。 */
export function stateOf(
  states: readonly { node_id: string; status: string }[],
  nodeId: string,
): string | undefined {
  return states.find((state) => state.node_id === nodeId)?.status;
}

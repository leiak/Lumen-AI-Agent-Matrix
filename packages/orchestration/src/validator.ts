/**
 * 编排 DSL 的**校验管线**（唯一实现）。
 *
 * 契约依据：
 *   - `docs/contracts/orchestration.schema.json`（JSON Schema 真源 + `x-platform-rules`）；
 *   - `docs/contracts/orchestration.md` §5（平台规则 O-01 ~ O-07）、§8.1（校验 API 用法）；
 *   - `docs/contracts/error-codes.yaml` 的 `20001`（`details.errors[]` 元素结构）；
 *   - [ADR-0004](../../../docs/adr/0004-temporal-as-orchestration-engine.md) 决策 6
 *     （图算法性校验在**保存时与提交时各执行一次**）；
 *   - [ADR-0017](../../../docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md)
 *     决策 5（已保存的 DSL 不可修改 = O-07）。
 *
 * ## 为什么只有**一份**实现
 *
 * §8.1 明文要求：「草稿走**与保存路径完全相同**的校验管线（O-01 ~ O-07），
 * 不存在『草稿能过、保存不过』的双实现」。
 * 因此本文件是**唯一**的校验实现：
 *
 *   - `validate` 端点（校验草稿）；
 *   - `create` / `update` 端点（保存前）；
 *   - `run` 端点（提交前，ADR-0004 决策 6 第 2 次执行）。
 *
 * 三条路径调用的是**同一个函数**，只是传入的 DSL 来源不同。
 *
 * ## 校验顺序
 *
 *   ① JSON Schema（结构 / 类型 / 取值域 / 封闭模型）；
 *   ② O-01 ~ O-04、O-06（图算法，**结构可读时**照跑）；
 *   ③ 表达式静态可解析性（§3.3）；
 *   ④ O-05（跨资源：能力是否存在，**需要查库**，由调用方提供端口）。
 *
 * ④ 放在最后：它的实现是 IO，代价最高，而前面任何一条不通过，
 * 这份 DSL 本来就**不该**被保存。
 */

import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { ORCHESTRATION_DSL_SCHEMA } from "@agentvisor/protocol";

import type { OrchestrationDocument, OrchestrationEdge, OrchestrationNode } from "./dsl";
import { toOrchestrationNodes } from "./dsl";
import { analyzeGraph } from "./graph";
import {
  analyzeExpression,
  checkJqExpression,
  checkJsonPathExpression,
  type ExpressionReference,
} from "./expressions";

/** 单条校验错误。 */
export interface DslValidationError {
  /**
   * 规则编号：JSON Schema 错误记为 `SCHEMA`，平台规则记为 `O-01` ~ `O-07`，
   * 表达式错误记为 `EXPR`。
   *
   * 它同时充当 `20001` 的 `details.errors[].keyword`——那是码表登记的唯一字段名。
   */
  readonly rule_id: string;
  /** 出错节点 id；与节点无关的错误为空串。 */
  readonly node_id: string;
  /** 人类可读说明。 */
  readonly message: string;
  /** 平台错误码（来自真源 `x-platform-rules`）。 */
  readonly code: number;
  /** 出错位置的 JSON Pointer（如 `/nodes/2/agent`）；与位置无关时为空串。 */
  readonly path: string;
}

/** 校验结论。 */
export interface DslValidationOutcome {
  /** 是否通过。 */
  readonly valid: boolean;
  /** 逐条错误。 */
  readonly errors: readonly DslValidationError[];
}

/**
 * `20001` 的 `details.errors[]` 元素（码表 `error-codes.yaml` 登记的结构）。
 *
 * 字段集**恰好四项**：`path` / `keyword` / `message` / `code`。
 * 平台规则编号落在 `keyword` 上——它是"这条错误由哪条规则判定"的唯一标识，
 * 而 `path` 给出定位（JSON Pointer），`code` 给出平台错误码。
 */
export interface DslErrorDetail {
  readonly path: string;
  readonly keyword: string;
  readonly message: string;
  readonly code: number;
}

/** 把校验错误转成 `details.errors[]` 的元素结构。 */
export function toErrorDetails(errors: readonly DslValidationError[]): DslErrorDetail[] {
  return errors.map((error) => ({
    path: error.path,
    keyword: error.rule_id,
    message: error.message,
    code: error.code,
  }));
}

/** 校验的作用域（用于错误消息里说清"在哪儿不成立"）。 */
export interface DslValidationScope {
  readonly project_id?: string;
  readonly environment_id?: string;
  readonly environment_name?: string;
}

/**
 * 能力存在性端口（O-05）。
 *
 * O-05 是**跨资源校验**——它要看目标项目、目标环境里已部署的智能体
 * 声明了哪些能力。纯函数做不了这件事，所以它是一个**端口**：
 * 调用方（`apps/api`）给出数据库实现，本包保持纯 TypeScript。
 */
export interface CapabilityResolver {
  /**
   * 该 `(agent_name, capability)` 在目标项目 / 环境下是否存在。
   *
   * @param agentName 智能体名（`agent.agent_name`）。
   * @param capability 能力名（`agent.capability`）。
   */
  exists(agentName: string, capability: string): Promise<boolean>;
}

/** 真源里登记的平台规则。 */
interface PlatformRule {
  readonly id: string;
  readonly error_code: number;
  readonly title: string;
}

/** 从真源读出规则表。 */
function readPlatformRules(): Map<string, PlatformRule> {
  const raw = ORCHESTRATION_DSL_SCHEMA["x-platform-rules"];
  const rules = new Map<string, PlatformRule>();
  if (Array.isArray(raw)) {
    for (const entry of raw as PlatformRule[]) {
      rules.set(entry.id, entry);
    }
  }
  return rules;
}

const PLATFORM_RULES = readPlatformRules();

/**
 * 取规则对应的平台错误码。
 *
 * 规则编号不在真源内时**抛错**——真源与代码漂移必须立刻暴露，
 * 而不是让调用方拿到一个编造的码位（与 Manifest 校验器同一纪律）。
 */
export function ruleErrorCode(ruleId: string): number {
  const rule = PLATFORM_RULES.get(ruleId);
  if (!rule) {
    throw new Error(`编排 DSL 真源里没有规则 ${ruleId}，拒绝使用未登记的错误码。`);
  }
  return rule.error_code;
}

/** JSON Schema 错误使用的规则编号。 */
export const SCHEMA_RULE_ID = "SCHEMA";

/** 表达式静态检查使用的规则编号。 */
export const EXPRESSION_RULE_ID = "EXPR";

/** 编译后的 JSON Schema 校验器（惰性编译，只编一次）。 */
let compiled: ValidateFunction | undefined;

function getValidator(): ValidateFunction {
  if (compiled) {
    return compiled;
  }
  const ajv = new Ajv2020({
    // 真源带 `x-platform-rules` 等平台扩展关键字，Ajv 的 strict 模式
    // 会把它们当"未知关键字"报错——它们由本包消费，不是错误。
    strict: false,
    allErrors: true,
    validateFormats: true,
  });
  // `ajv-formats` 的插件类型绑定在 `Ajv` 上，而 2020 方言的类与它是两个类型；
  // 运行时行为一致（插件只调用 `addFormat`）。
  addFormats(ajv);
  compiled = ajv.compile(ORCHESTRATION_DSL_SCHEMA as Record<string, unknown>);
  return compiled;
}

/** 从 JSON Pointer 里取出节点下标（`/nodes/3/agent` → `3`）。 */
function nodeIndexOf(instancePath: string): number | undefined {
  const match = /^\/nodes\/(\d+)/.exec(instancePath);
  if (!match?.[1]) {
    return undefined;
  }
  return Number(match[1]);
}

/** 读一个对象字段（非对象 → `undefined`）。 */
function readProp(source: unknown, key: string): unknown {
  if (source === null || typeof source !== "object" || Array.isArray(source)) {
    return undefined;
  }
  return (source as Record<string, unknown>)[key];
}

/** 读一个**普通对象**字段（数组 / 非对象 → `undefined`）。 */
function readRecord(source: unknown, key: string): Record<string, unknown> | undefined {
  const value = readProp(source, key);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

/**
 * 读出 DSL 的节点列表。
 *
 * 结构不合法时（`nodes` 不是数组、元素不是对象）返回 `undefined`——
 * 此时**图算法无从谈起**，只报 Schema 错误。
 */
function readNodes(input: unknown): readonly OrchestrationNode[] | undefined {
  const raw = readProp(input, "nodes");
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const usable = raw.filter(
    (entry): entry is Record<string, unknown> =>
      entry !== null && typeof entry === "object" && !Array.isArray(entry),
  );
  return usable as unknown as readonly OrchestrationNode[];
}

/** 读出 DSL 的边列表（结构不合法 → `undefined`）。 */
function readEdges(input: unknown): readonly OrchestrationEdge[] | undefined {
  const raw = readProp(input, "edges");
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const usable = raw.filter(
    (entry): entry is Record<string, unknown> =>
      entry !== null && typeof entry === "object" && !Array.isArray(entry),
  );
  return usable as unknown as readonly OrchestrationEdge[];
}

/** 把 Ajv 的一条错误翻译成校验错误。 */
function translateSchemaError(error: ErrorObject, document: unknown): DslValidationError {
  const index = nodeIndexOf(error.instancePath);
  const nodes = readProp(document, "nodes");
  const node: unknown =
    Array.isArray(nodes) && index !== undefined ? (nodes as readonly unknown[])[index] : undefined;
  const nodeId = readProp(node, "id");
  // `required` 错误的 `instancePath` 指向**对象**，缺失的字段名在
  // `params.missingProperty` 里——不补上它，定位就少了一层。
  const missing = (error.params as { missingProperty?: unknown } | undefined)?.missingProperty;
  const path =
    typeof missing === "string" ? `${error.instancePath}/${missing}` : error.instancePath;
  return {
    rule_id: SCHEMA_RULE_ID,
    node_id: typeof nodeId === "string" ? nodeId : "",
    message: error.message ?? "不满足编排 DSL Schema",
    code: ruleErrorCode("O-01"),
    path,
  };
}

/** 作用域的人话标签（用于 O-05 的消息）。 */
function scopeLabel(scope: DslValidationScope | undefined): string {
  const project = scope?.project_id ?? "当前项目";
  const environment = scope?.environment_name ?? scope?.environment_id ?? "当前环境";
  return `项目 ${project} 环境 ${environment}`;
}

/**
 * 读节点上的 `agent` 引用。
 *
 * 返回**可选字段**的宽类型——因为 O-04 要能报出"字段缺失"，
 * 而生成物的类型里这些字段是必填的（schema 层已用 `required` 约束）。
 */
function readAgentRef(node: OrchestrationNode): {
  readonly agent_name?: string;
  readonly capability?: string;
} {
  return node.agent ?? {};
}

/**
 * 悬空边应当报在哪个节点上。
 *
 * 报在**存在**的那个端点上（边的另一头指向了不存在的节点），
 * 两端都不存在时才退回 `from`。
 *
 * 契约测试 `TC-ORC-O02-1`：边 `to` 指向不存在的节点 `rule_edg`，
 * 要求 `node_id == "rule_edge"`（存在的那个端点）、`message` 指明 `rule_edg`。
 */
function danglingNodeId(
  edge: OrchestrationEdge,
  nodeIds: ReadonlySet<string>,
  missingSide: "from" | "to",
): string {
  const other = missingSide === "from" ? edge.to : edge.from;
  return nodeIds.has(other) ? other : edge.from;
}

/** 一条表达式及其在 DSL 里的位置（用于错误定位）。 */
interface ExpressionSite {
  /** 所属节点 id（边上的表达式没有所属节点 → 空串）。 */
  readonly nodeId: string;
  /** 表达式文本。 */
  readonly text: string;
  /** 该表达式在 DSL 里的可读位置（写进错误消息）。 */
  readonly where: string;
  /** 该表达式在 DSL 里的 JSON Pointer（写进 `path`）。 */
  readonly path: string;
}

/** 收集节点上的全部表达式。 */
function collectNodeExpressions(node: OrchestrationNode, nodeIndex: number): ExpressionSite[] {
  const sites: ExpressionSite[] = [];
  const base = `/nodes/${nodeIndex}`;
  const push = (text: unknown, where: string, path: string): void => {
    if (typeof text === "string") {
      sites.push({ nodeId: node.id, text, where, path: `${base}${path}` });
    }
  };

  const inputMap = readRecord(node, "input_map");
  if (inputMap !== undefined) {
    for (const [key, value] of Object.entries(inputMap)) {
      push(value, `input_map.${key}`, `/input_map/${key}`);
    }
  }
  const outputMap = readRecord(node, "output_map");
  if (outputMap !== undefined) {
    for (const [key, value] of Object.entries(outputMap)) {
      push(value, `output_map.${key}`, `/output_map/${key}`);
    }
  }
  push(node.expr, "expr", "/expr");

  const cases = node.cases;
  if (Array.isArray(cases)) {
    for (const [index, item] of cases.entries()) {
      push(readProp(item, "when"), `cases[${index}].when`, `/cases/${index}/when`);
    }
  }

  const transform = node.transform;
  if (transform !== undefined) {
    if (transform.op === "template") {
      push(transform.template, "transform.template", "/transform/template");
    } else {
      // jq / jsonpath 的表达式由**结构级**检查单独处理（不是插值表达式）。
      push(transform.expr, `transform.expr(${transform.op})`, "/transform/expr");
    }
  }

  const subflow = node.subflow;
  if (subflow !== undefined) {
    const subflowMap = readRecord(subflow, "input_map");
    if (subflowMap !== undefined) {
      for (const [key, value] of Object.entries(subflowMap)) {
        push(value, `subflow.input_map.${key}`, `/subflow/input_map/${key}`);
      }
    }
  }

  return sites;
}

/** 收集边上的条件表达式。 */
function collectEdgeExpressions(edges: readonly OrchestrationEdge[]): ExpressionSite[] {
  const sites: ExpressionSite[] = [];
  edges.forEach((edge, index) => {
    if (typeof edge.condition === "string") {
      sites.push({
        nodeId: edge.from,
        text: edge.condition,
        where: `edge(${edge.from} → ${edge.to}).condition`,
        path: `/edges/${index}/condition`,
      });
    }
  });
  return sites;
}

/** 校验一条表达式的插值与引用。 */
function checkExpressionSite(
  site: ExpressionSite,
  declaredInputs: ReadonlySet<string>,
  declaredVariables: ReadonlySet<string>,
  nodeIds: ReadonlySet<string>,
): DslValidationError[] {
  const errors: DslValidationError[] = [];
  const analysis = analyzeExpression(site.text);

  if (!analysis.interpolationOk) {
    errors.push({
      rule_id: EXPRESSION_RULE_ID,
      node_id: site.nodeId,
      message: `${site.where}：${analysis.interpolationProblem ?? "插值不合法"}`,
      code: ruleErrorCode("O-01"),
      path: site.path,
    });
    // 插值都不配平时，引用抽取的结果不可信——不再往下查。
    return errors;
  }

  for (const reference of analysis.references) {
    const problem = checkReference(reference, declaredInputs, declaredVariables, nodeIds);
    if (problem !== undefined) {
      errors.push({
        rule_id: EXPRESSION_RULE_ID,
        node_id: site.nodeId,
        message: `${site.where}：${problem}`,
        code: ruleErrorCode("O-01"),
        path: site.path,
      });
    }
  }

  return errors;
}

/** 判断一条引用是否指向不存在的名字（存在 → `undefined`）。 */
function checkReference(
  reference: ExpressionReference,
  declaredInputs: ReadonlySet<string>,
  declaredVariables: ReadonlySet<string>,
  nodeIds: ReadonlySet<string>,
): string | undefined {
  switch (reference.kind) {
    case "inputs":
      return declaredInputs.has(reference.name)
        ? undefined
        : `引用了未声明的入口参数 inputs.${reference.name}`;
    case "variables":
      return declaredVariables.has(reference.name)
        ? undefined
        : `引用了未声明的编排变量 variables.${reference.name}`;
    case "nodes":
      return nodeIds.has(reference.name) ? undefined : `引用了不存在的节点 nodes.${reference.name}`;
    default:
      return undefined;
  }
}

/** `transform` 节点的 jq / jsonpath 结构级检查。 */
function checkTransformExpressions(
  node: OrchestrationNode,
  nodeIndex: number,
): DslValidationError[] {
  const transform = node.transform;
  if (transform === undefined || transform === null) {
    return [];
  }
  const expr = transform.expr;
  if (typeof expr !== "string" || expr.trim() === "") {
    return [];
  }
  const result =
    transform.op === "jq"
      ? checkJqExpression(expr)
      : transform.op === "jsonpath"
        ? checkJsonPathExpression(expr)
        : { ok: true as const };
  if (result.ok) {
    return [];
  }
  return [
    {
      rule_id: EXPRESSION_RULE_ID,
      node_id: node.id,
      message: `transform.expr(${transform.op})：${result.problem ?? "表达式不合法"}`,
      code: ruleErrorCode("O-01"),
      path: `/nodes/${nodeIndex}/transform/expr`,
    },
  ];
}

/** 结构校验的结论（带已解析的文档）。 */
export interface DslStructureOutcome {
  /** 是否通过了结构校验。 */
  readonly ok: boolean;
  /** 逐条错误。 */
  readonly errors: readonly DslValidationError[];
  /** 通过时的文档（已通过 JSON Schema 校验，形状可信）。 */
  readonly document?: OrchestrationDocument;
}

/**
 * **同步**的结构校验：JSON Schema + O-01 ~ O-04 / O-06 + 表达式静态检查。
 *
 * 不含 O-05——它需要查库，是 IO。
 *
 * ## 为什么 Schema 失败**不**提前返回
 *
 * 契约测试 `TC-ORC-O04-1` 要求：`agent` 节点缺 `capability` 时，
 * `errors[]` **同时**含有 `rule_id == "SCHEMA"`（Schema 的 `required` 错误）
 * 与 `rule_id == "O-04"`（平台的跨类型条件必填）。
 *
 * 因此 Schema 错误与平台规则错误是**并列收集**的，不是短路关系：
 * 只要 `nodes` / `edges` 在结构上仍可读，图算法照跑不误。
 */
export function validateDslStructure(input: unknown): DslStructureOutcome {
  const errors: DslValidationError[] = [];

  // ---- ① JSON Schema ----
  const validator = getValidator();
  if (!validator(input)) {
    for (const error of validator.errors ?? []) {
      errors.push(translateSchemaError(error, input));
    }
  }

  // ---- 结构上仍可读才继续做图算法 ----
  const nodes = readNodes(input);
  const edges = readEdges(input);
  if (nodes === undefined || edges === undefined) {
    return { ok: false, errors };
  }

  const document = input as OrchestrationDocument;
  const nodeIds = new Set(nodes.map((node) => node.id));
  const nodeIndexById = new Map(nodes.map((node, index) => [node.id, index]));
  const analysis = analyzeGraph([...nodeIds], edges);

  // ---- O-01：图中不得有环 ----
  if (analysis.cycle !== null) {
    const cycleHead = analysis.cycle[0] ?? "";
    errors.push({
      rule_id: "O-01",
      node_id: cycleHead,
      message: `图中存在环：${analysis.cycle.join(" → ")} → ${cycleHead}`,
      code: ruleErrorCode("O-01"),
      path: `/nodes/${nodeIndexById.get(cycleHead) ?? 0}`,
    });
  }

  // ---- O-02：边的端点必须指向存在的节点 ----
  edges.forEach((edge, index) => {
    // `analyzeGraph` 对同一条边最多产出**两条**悬空记录（两端都不存在时）。
    // 这里取第一条（`from` 优先于 `to`）作为**主悬空侧**，
    // 另一侧存在时，报在那个存在的节点上。
    const dangling = analysis.danglingEdges.filter((item) => item.edge === edge);
    const primary = dangling[0];
    if (primary === undefined) {
      return;
    }
    errors.push({
      rule_id: "O-02",
      node_id: danglingNodeId(edge, nodeIds, primary.side),
      message: `边的 ${primary.side} 指向不存在的节点 ${primary.missing}`,
      code: ruleErrorCode("O-02"),
      path: `/edges/${index}`,
    });
  });

  // ---- O-03：至少一个 end 节点 ----
  if (!nodes.some((node) => node.type === "end")) {
    errors.push({
      rule_id: "O-03",
      node_id: "",
      message: "缺少 `end` 节点：至少需要一个 type=end 的节点",
      code: ruleErrorCode("O-03"),
      path: "/nodes",
    });
  }

  // ---- O-04：type=agent 必须声明 agent.agent_name 与 agent.capability ----
  nodes.forEach((node, index) => {
    if (node.type !== "agent") {
      return;
    }
    const agent = readAgentRef(node);
    if (agent.agent_name === undefined || agent.capability === undefined) {
      errors.push({
        rule_id: "O-04",
        node_id: node.id,
        message: "type=agent 的节点必须声明 agent.agent_name 与 agent.capability",
        code: ruleErrorCode("O-04"),
        path: `/nodes/${index}/agent`,
      });
    }
  });

  // ---- O-06：入口节点必须唯一 ----
  if (analysis.entryNodeIds.length !== 1) {
    errors.push({
      rule_id: "O-06",
      node_id: "",
      message:
        analysis.entryNodeIds.length === 0
          ? "没有入口节点：图中不存在入度为 0 的节点"
          : `存在多个互不相连的起始子图：入口节点为 ${analysis.entryNodeIds.join("、")}`,
      code: ruleErrorCode("O-06"),
      path: "/nodes",
    });
  }

  // ---- ③ 表达式静态可解析性（§3.3）----
  const declaredInputs = new Set(Object.keys(readRecord(input, "inputs") ?? {}));
  const declaredVariables = new Set(Object.keys(readRecord(input, "variables") ?? {}));
  const sites: ExpressionSite[] = [];
  nodes.forEach((node, index) => {
    sites.push(...collectNodeExpressions(node, index));
    errors.push(...checkTransformExpressions(node, index));
  });
  sites.push(...collectEdgeExpressions(edges));
  for (const site of sites) {
    errors.push(...checkExpressionSite(site, declaredInputs, declaredVariables, nodeIds));
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, errors, document };
}

/**
 * 完整校验（结构 + O-05）。
 *
 * @param input 待校验的 DSL（**未解析**的请求体原样传进来）。
 * @param options 作用域与能力解析端口。
 */
export async function validateOrchestrationDsl(
  input: unknown,
  options: {
    readonly scope?: DslValidationScope;
    readonly capabilities?: CapabilityResolver;
  } = {},
): Promise<DslValidationOutcome> {
  const structure = validateDslStructure(input);
  if (!structure.ok || structure.document === undefined) {
    return { valid: false, errors: structure.errors };
  }

  const errors: DslValidationError[] = [...structure.errors];
  const document = structure.document;

  // ---- ④ O-05：引用的能力必须存在于目标项目已部署的智能体中 ----
  if (options.capabilities !== undefined) {
    const nodes = toOrchestrationNodes(document.nodes);
    for (const [index, node] of nodes.entries()) {
      if (node.type !== "agent") {
        continue;
      }
      const { agent_name: agentName, capability } = readAgentRef(node);
      if (typeof agentName !== "string" || typeof capability !== "string") {
        // O-04 已经报过，O-05 不重复报。
        continue;
      }
      const exists = await options.capabilities.exists(agentName, capability);
      if (!exists) {
        errors.push({
          rule_id: "O-05",
          node_id: node.id,
          message: `${scopeLabel(options.scope)}中不存在 agent_name=${agentName} 的 capability=${capability}`,
          code: ruleErrorCode("O-05"),
          path: `/nodes/${index}/agent`,
        });
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

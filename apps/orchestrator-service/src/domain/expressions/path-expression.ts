/**
 * **路径表达式**（jsonpath / jq 子集）——纯 TypeScript，无 IO（ES-10）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §2.6（`transform` 的三种算子）、
 * §3.2（`transform.expr` 表达变换本身）、§3.3 ③（`jq` / `jsonpath` 表达式
 * 能否被解析器解析）；C-121（平台**不**引入 jq / jsonpath 解析器依赖）、
 * C-128（子集的**确切边界**）。
 *
 * ## 为什么是"子集"而不是完整实现
 *
 * 契约没有给出 jq / jsonpath 的完整语法，只要求"能被解析器解析"。
 * 平台若引入完整的 jq 实现，就得在契约之外**另立一套语法**，
 * 而 DSL 的语义真源只有一份（C-121 已裁决：不引入解析器依赖）。
 *
 * 所以这里给出一个**枚举出来的**子集：能被列出来的语法，
 * 才能被写进文档、被测试、被审计。
 *
 * ## jsonpath 子集
 *
 * ```text
 * program := '$' segment*
 * segment := '.' ident | '.' '*' | '[' int ']' | '[' '*' ']'
 * ```
 *
 * 例：`$.hit`、`$.a.b`、`$.items[0]`、`$.items[*].id`、`$.a.*`
 *
 * 语义：先算出**全部匹配**，0 个匹配 → `undefined`；1 个 → 该值本身；
 * 多个 → 匹配值组成的**数组**。
 *
 * ## jq 子集
 *
 * ```text
 * program := stage ('|' stage)*
 * stage   := path | select
 * path    := '.' segment*
 * segment := '.' ident | '.' '[' int ']' | '.' '[]'
 * select  := 'select' '(' expression ')'
 * ```
 *
 * 例：`.hit`、`.a.b`、`.items[0]`、`.items[]`、`.items[] | select(.approved) | .id`
 *
 * 语义：单值。字段缺失 → `null`（jq 的口径）；`select` 在数组上**逐元素**求值，
 * 条件里的 `.` 是**当前元素**；字段路径作用在**数组**上时，对每个元素各取一次
 * 字段并收集成数组（jq 的 `.items[] | select(.ok) | .id` 依赖这一条）。
 */

import { ExpressionError } from "./ast";
import { evaluateExpression } from "./evaluator";
import { parseExpression } from "./parser";
import type { Expression } from "./ast";
import type { OrchestrationScope } from "../execution/execution-types";

/** 路径表达式的方言。 */
export type PathFlavor = "jsonpath" | "jq";

/** jsonpath 的一段。 */
type JsonPathSegment =
  | { readonly kind: "field"; readonly name: string }
  | { readonly kind: "wildcard" }
  | { readonly kind: "index"; readonly index: number };

/** jq 的一段。 */
type JqSegment =
  | { readonly kind: "field"; readonly name: string }
  | { readonly kind: "index"; readonly index: number }
  | { readonly kind: "iterate" };

/** jq 的一级。 */
type JqStage =
  | { readonly kind: "path"; readonly segments: readonly JqSegment[] }
  | { readonly kind: "select"; readonly condition: Expression };

/**
 * 在 `document` 上求值一条路径表达式。
 *
 * @throws ExpressionError 表达式不属于本文档定义的子集。
 */
export function applyPathExpression(
  expression: string,
  document: unknown,
  flavor: PathFlavor,
  scope: OrchestrationScope,
): unknown {
  const trimmed = expression.trim();
  if (trimmed === "") {
    throw new ExpressionError("路径表达式为空", 0);
  }
  return flavor === "jsonpath" ? evalJsonPath(trimmed, document) : evalJq(trimmed, document, scope);
}

// ------------------------------------------------------------------ jsonpath

/** 求值 jsonpath 子集。 */
function evalJsonPath(expression: string, document: unknown): unknown {
  const segments = parseJsonPath(expression);
  const matches = collectMatches([document], segments);
  if (matches.length === 0) {
    return undefined;
  }
  if (matches.length === 1) {
    return matches[0];
  }
  return matches;
}

/** 解析 jsonpath 子集。 */
function parseJsonPath(expression: string): JsonPathSegment[] {
  if (!expression.startsWith("$")) {
    throw new ExpressionError(`jsonpath 表达式必须以 $ 开头：${expression}`, 0);
  }
  const segments: JsonPathSegment[] = [];
  let index = 1;
  while (index < expression.length) {
    const char = expression[index];
    if (char === ".") {
      const next = expression[index + 1];
      if (next === "*") {
        segments.push({ kind: "wildcard" });
        index += 2;
        continue;
      }
      const name = readIdentifier(expression, index + 1);
      segments.push({ kind: "field", name });
      index += 1 + name.length;
      continue;
    }
    if (char === "[") {
      const closing = expression.indexOf("]", index);
      if (closing === -1) {
        throw new ExpressionError("jsonpath 的 `[` 没有闭合", index);
      }
      const inner = expression.slice(index + 1, closing).trim();
      if (inner === "*") {
        segments.push({ kind: "wildcard" });
      } else if (/^\d+$/.test(inner)) {
        segments.push({ kind: "index", index: Number(inner) });
      } else {
        throw new ExpressionError(`jsonpath 的下标只支持数字或 *：${inner}`, index);
      }
      index = closing + 1;
      continue;
    }
    throw new ExpressionError(`jsonpath 表达式这里无法解析：${expression.slice(index)}`, index);
  }
  return segments;
}

/** 逐段收集匹配值。 */
function collectMatches(
  values: readonly unknown[],
  segments: readonly JsonPathSegment[],
): unknown[] {
  let current: unknown[] = [...values];
  for (const segment of segments) {
    const next: unknown[] = [];
    for (const value of current) {
      next.push(...expandSegment(value, segment));
    }
    current = next;
  }
  return current;
}

/** 展开一段（无匹配的丢弃）。 */
function expandSegment(value: unknown, segment: JsonPathSegment): unknown[] {
  if (segment.kind === "field") {
    if (!isRecord(value) || !(segment.name in value)) {
      return [];
    }
    return [value[segment.name]];
  }
  if (segment.kind === "index") {
    if (!Array.isArray(value)) {
      return [];
    }
    const elements = value as unknown[];
    const element = elements[segment.index];
    return element === undefined ? [] : [element];
  }
  if (Array.isArray(value)) {
    return [...(value as unknown[])];
  }
  if (isRecord(value)) {
    return Object.values(value);
  }
  return [];
}

// ------------------------------------------------------------------ jq

/** 求值 jq 子集。 */
function evalJq(expression: string, document: unknown, scope: OrchestrationScope): unknown {
  const stages = parseJq(expression);
  let value: unknown = document;
  for (const stage of stages) {
    value = applyJqStage(stage, value, scope);
  }
  return value;
}

/** 解析 jq 子集。 */
function parseJq(expression: string): JqStage[] {
  const stages: JqStage[] = [];
  for (const part of splitPipeline(expression)) {
    stages.push(parseJqStage(part.trim()));
  }
  return stages;
}

/** 按 `|` 切分（括号内不切）。 */
function splitPipeline(expression: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of expression) {
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
    }
    if (char === "|" && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

/** 解析 jq 的一级。 */
function parseJqStage(source: string): JqStage {
  if (source.startsWith("select(")) {
    const closing = source.lastIndexOf(")");
    if (closing === -1) {
      throw new ExpressionError("select( 没有闭合", 0);
    }
    const inner = source.slice("select(".length, closing);
    return { kind: "select", condition: parseExpression(inner) };
  }
  if (!source.startsWith(".")) {
    throw new ExpressionError(`jq 表达式必须以 . 开头：${source}`, 0);
  }
  return { kind: "path", segments: parseJqSegments(source) };
}

/**
 * 解析 jq 的路径段。
 *
 * jq 的路径以 `.` 开头，之后是**若干段**：字段名、`[n]` 下标、`[]` 迭代。
 * 字段名之间可以用 `.` 分隔（`.a.b`），也可以直接相连（jq 允许 `.a.b` 与
 * `.a|…` 混排）；这里统一按"`.` 是分隔符"处理。
 */
function parseJqSegments(source: string): JqSegment[] {
  const segments: JqSegment[] = [];
  let index = 1;
  while (index < source.length) {
    const char = source[index] ?? "";
    if (char === ".") {
      index += 1;
      continue;
    }
    if (char === "[") {
      const closing = source.indexOf("]", index);
      if (closing === -1) {
        throw new ExpressionError("jq 的 `[` 没有闭合", index);
      }
      const inner = source.slice(index + 1, closing).trim();
      if (inner === "") {
        segments.push({ kind: "iterate" });
      } else if (/^\d+$/.test(inner)) {
        segments.push({ kind: "index", index: Number(inner) });
      } else {
        throw new ExpressionError(`jq 的下标只支持数字：${inner}`, index);
      }
      index = closing + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      const name = readIdentifier(source, index);
      segments.push({ kind: "field", name });
      index += name.length;
      continue;
    }
    throw new ExpressionError(`jq 表达式这里无法解析：${source.slice(index)}`, index);
  }
  return segments;
}

/** 求值 jq 的一级。 */
function applyJqStage(stage: JqStage, value: unknown, scope: OrchestrationScope): unknown {
  if (stage.kind === "select") {
    return applySelect(stage.condition, value, scope);
  }
  const first = stage.segments[0];
  if (Array.isArray(value) && first !== undefined && first.kind === "field") {
    // jq 的 `.field` 作用在**数组**上时，是对每个元素各取一次字段
    // （`.items[] | select(.ok) | .id` 就靠这一条）。
    // 单值语义下把多个输出**收集成数组**，取不到字段的元素丢弃。
    const mapped: unknown[] = [];
    for (const element of value) {
      const result = applyJqPath(stage.segments, element);
      if (result !== null && result !== undefined) {
        mapped.push(result);
      }
    }
    return mapped;
  }
  return applyJqPath(stage.segments, value);
}

/** 沿路径逐段求值。 */
function applyJqPath(segments: readonly JqSegment[], value: unknown): unknown {
  let current = value;
  for (const segment of segments) {
    current = applyJqSegment(current, segment);
  }
  return current;
}

/** 求值 jq 的一段。 */
function applyJqSegment(value: unknown, segment: JqSegment): unknown {
  if (segment.kind === "field") {
    return isRecord(value) ? (value[segment.name] ?? null) : null;
  }
  if (segment.kind === "index") {
    if (!Array.isArray(value)) {
      return null;
    }
    const elements = value as unknown[];
    const element = elements[segment.index];
    return element === undefined ? null : element;
  }
  return Array.isArray(value) ? [...(value as unknown[])] : null;
}

/** `select(...)`：在数组上逐元素过滤。 */
function applySelect(condition: Expression, value: unknown, scope: OrchestrationScope): unknown {
  if (!Array.isArray(value)) {
    const kept = evaluateExpression(condition, { ...scope, current: value });
    return kept ? value : null;
  }
  return value.filter((element) => {
    const kept = evaluateExpression(condition, { ...scope, current: element });
    return kept === true;
  });
}

// ------------------------------------------------------------------ 工具

/** 读一个标识符（返回读到的名字）。 */
function readIdentifier(source: string, start: number): string {
  let index = start;
  while (index < source.length && /[A-Za-z0-9_]/.test(source[index] ?? "")) {
    index += 1;
  }
  if (index === start) {
    throw new ExpressionError(`这里应该是一个名字：${source.slice(start)}`, start);
  }
  return source.slice(start, index);
}

/** 是否是普通对象（不是数组、不是 null）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 表达式**求值**（纯 TypeScript，无 IO —— ES-10）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §3.2（表达式方言）、§3.3
 * （表达式的语法与求值由执行引擎负责）；C-128（方言子集）。
 *
 * ## 求值是**纯**的
 *
 * 求值只读作用域，不读时钟、不读数据库、不读环境变量。
 * 同一份作用域 + 同一段表达式 ⇒ 同一个结果，**永远**如此。
 * 这是 Temporal 重放一致性的前提（ADR-0017 决策 5）：
 * 重放时读的是事件历史里的作用域快照，而不是"今天的"作用域。
 *
 * ## 引用不存在的名字**不是**错误
 *
 * `inputs.missing` 求值结果是 `undefined`，不是异常。
 *
 * 理由：契约 §3.3 明确「**语义**正确性（类型是否匹配、路径是否有数据…）
 * 不在静态检查范围，只在运行期暴露」——"运行期暴露"意味着**运行期能观察到**，
 * 而不是"整个编排炸掉"。`{{ inputs.order_id != '' }}` 在 `order_id` 没注入时
 * 求值为 `true`（`undefined != ''`），条件节点因此不命中 `cases`，
 * 路径自然不再流转——这正是 §3.1 描述的行为。
 */

import type { OrchestrationScope } from "../execution/execution-types";
import { isTruthy } from "../truthy";
import type { BinaryOperator, Expression, PathSegment } from "./ast";

/**
 * 在给定作用域上求值一个表达式。
 *
 * @throws ExpressionError 表达式结构不合法（求值期才发现的路径错误）。
 */
export function evaluateExpression(expression: Expression, scope: OrchestrationScope): unknown {
  switch (expression.kind) {
    case "literal":
      return expression.value;
    case "reference":
      return resolveReference(expression.segments, expression.relative, scope);
    case "not":
      return !isTruthy(evaluateExpression(expression.operand, scope));
    case "binary":
      return evaluateBinary(expression.operator, expression.left, expression.right, scope);
    default:
      return undefined;
  }
}

/** 求值一个二元运算。 */
function evaluateBinary(
  operator: BinaryOperator,
  left: Expression,
  right: Expression,
  scope: OrchestrationScope,
): unknown {
  if (operator === "&&") {
    // 短路：左假时**不求**右（与 JS 一致，也避免右边的引用出错）。
    return isTruthy(evaluateExpression(left, scope))
      ? isTruthy(evaluateExpression(right, scope))
      : false;
  }
  if (operator === "||") {
    return isTruthy(evaluateExpression(left, scope))
      ? true
      : isTruthy(evaluateExpression(right, scope));
  }
  const leftValue = evaluateExpression(left, scope);
  const rightValue = evaluateExpression(right, scope);
  switch (operator) {
    case "==":
      return valuesEqual(leftValue, rightValue);
    case "!=":
      return !valuesEqual(leftValue, rightValue);
    case ">":
      return compareOrdered(leftValue, rightValue, (a, b) => a > b);
    case ">=":
      return compareOrdered(leftValue, rightValue, (a, b) => a >= b);
    case "<":
      return compareOrdered(leftValue, rightValue, (a, b) => a < b);
    case "<=":
      return compareOrdered(leftValue, rightValue, (a, b) => a <= b);
    default:
      return undefined;
  }
}

/** 比较两个值是否相等（对象 / 数组按结构比）。 */
export function valuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (left === null || right === null || left === undefined || right === undefined) {
    return false;
  }
  if (typeof left !== typeof right) {
    return false;
  }
  if (typeof left !== "object") {
    return false;
  }
  return stableStringify(left) === stableStringify(right);
}

/** 有序比较（两边都必须是数字或都必须是字符串，否则判为假）。 */
function compareOrdered(
  left: unknown,
  right: unknown,
  compare: (a: number | string, b: number | string) => boolean,
): boolean {
  if (typeof left === "number" && typeof right === "number") {
    return compare(left, right);
  }
  if (typeof left === "string" && typeof right === "string") {
    return compare(left, right);
  }
  return false;
}

/** 解析一个引用（相对引用以 `scope.current` 为根）。 */
function resolveReference(
  segments: readonly PathSegment[],
  relative: boolean,
  scope: OrchestrationScope,
): unknown {
  if (relative) {
    return descend(scope.current, segments);
  }
  return descend(rootOf(segments, scope), segments.slice(1));
}

/** 沿若干段路径下钻。 */
function descend(current: unknown, segments: readonly PathSegment[]): unknown {
  let value = current;
  for (const segment of segments) {
    value = stepInto(value, segment);
  }
  return value;
}

/** 取引用的根（`inputs` / `variables` / `nodes` / `result`）。 */
function rootOf(segments: readonly PathSegment[], scope: OrchestrationScope): unknown {
  const first = segments[0];
  if (first === undefined || first.kind !== "field") {
    return undefined;
  }
  switch (first.name) {
    case "inputs":
      return scope.inputs;
    case "variables":
      return scope.variables;
    case "nodes":
      return scope.nodes;
    case "result":
      return scope.result;
    default:
      return undefined;
  }
}

/** 沿一段路径下钻。 */
function stepInto(current: unknown, segment: PathSegment): unknown {
  if (segment.kind === "index") {
    if (!Array.isArray(current)) {
      return undefined;
    }
    return current[segment.index];
  }
  if (current === null || typeof current !== "object") {
    return undefined;
  }
  return (current as Record<string, unknown>)[segment.name];
}

/** 结构化比较用的稳定序列化（键排序）。 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value ?? null) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
}

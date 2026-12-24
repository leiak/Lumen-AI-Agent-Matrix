/**
 * 编排**表达式方言**的运行期实现（`apps/orchestrator-service` 私有领域层）。
 *
 * 装的是"怎么算"：词法、语法、求值、路径算子、插值切分。
 *
 * 这里是 app 内部的领域层（ES-10 纯 TS、ES-11 无业务分支、ES-12 不碰外部系统），
 * **不是**一个公共包——理由见 `runtime-evaluator.ts` 的文件头。
 */

export { ExpressionError, tokenize } from "./ast";
export type { BinaryOperator, Expression, PathSegment, Token, TokenKind } from "./ast";
export { parseExpression } from "./parser";
export { evaluateExpression, valuesEqual } from "./evaluator";
export { applyPathExpression } from "./path-expression";
export type { PathFlavor } from "./path-expression";
export { soleInterpolation, splitInterpolation } from "./interpolation";
export type { InterpolationPart } from "./interpolation";
export { RuntimeEvaluator } from "./runtime-evaluator";

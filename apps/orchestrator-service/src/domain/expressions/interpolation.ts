/**
 * **`{{ }}` 插值**的切分（纯 TypeScript，无 IO —— ES-10）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §3.2（插值语法）、
 * §3.3 ①（`{{ }}` 是否配对、是否为空）；C-128。
 *
 * ## 两种用法
 *
 * | 写法                       | 语义                                   |
 * | -------------------------- | -------------------------------------- |
 * | `"{{ expr }}"`（整串就是一个插值） | 求值结果是**原值**（不转字符串）      |
 * | `"订单 {{ expr }} 需要复核"`        | 求值结果**转成字符串**后拼接          |
 *
 * 第一种是"取值"，第二种是"渲染"。混为一谈会让
 * `output_map: {"hit": "{{ result.hit }}"}` 把布尔值变成字符串 `"true"`——
 * 下游再用 `{{ nodes.x.output.hit }}` 比较时类型对不上。
 */

import { ExpressionError } from "./ast";

/** 插值的一段。 */
export type InterpolationPart =
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "expression"; readonly text: string };

/**
 * 把一段文本切成"字面量 / 表达式"若干段。
 *
 * @throws ExpressionError `{{` 没有配对的 `}}`（或插值内容为空）。
 */
export function splitInterpolation(text: string): InterpolationPart[] {
  const parts: InterpolationPart[] = [];
  let index = 0;
  let literalStart = 0;

  while (index < text.length) {
    const open = text.indexOf("{{", index);
    if (open === -1) {
      break;
    }
    const close = text.indexOf("}}", open + 2);
    if (close === -1) {
      throw new ExpressionError("插值没有闭合（缺少 `}}`）", open);
    }
    if (open > literalStart) {
      parts.push({ kind: "literal", text: text.slice(literalStart, open) });
    }
    const inner = text.slice(open + 2, close).trim();
    if (inner === "") {
      throw new ExpressionError("插值内容为空", open);
    }
    parts.push({ kind: "expression", text: inner });
    index = close + 2;
    literalStart = index;
  }

  if (literalStart < text.length) {
    parts.push({ kind: "literal", text: text.slice(literalStart) });
  }
  if (parts.length === 0) {
    parts.push({ kind: "literal", text: text });
  }
  return parts;
}

/**
 * 判断一段文本**整体**是不是一个插值。
 *
 * 返回内部表达式；不是则返回 `undefined`。
 */
export function soleInterpolation(text: string): string | undefined {
  const parts = splitInterpolation(text);
  if (parts.length !== 1) {
    return undefined;
  }
  const only = parts[0];
  return only?.kind === "expression" ? only.text : undefined;
}

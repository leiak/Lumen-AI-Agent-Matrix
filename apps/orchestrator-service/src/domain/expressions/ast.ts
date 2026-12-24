/**
 * 表达式**词法**与**抽象语法树**（纯 TypeScript，无 IO —— ES-10）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §3.2（表达式方言）、
 * §3.3（表达式的语法与求值由执行引擎负责）；冲突台账 C-128（本方言的**确切子集**）。
 *
 * ## 这份方言是什么
 *
 * 契约 §3.2 只给了三样东西：`{{ }}` 插值语法、三类引用
 * （`inputs.<name>` / `variables.<name>` / `nodes.<node_id>.output.<key>`），
 * 以及 §4.1 示例里出现的 `!=` 比较与 `result.<key>`。
 *
 * 但 §4.1 的示例表达式 `{{ inputs.order_id != '' }}` 已经要求**比较运算**，
 * 而 §3.2 的"条件"语义（`cases[].when` 求值为真）又要求**布尔语义**。
 * 契约没有穷举运算符，因此本文件把方言**收敛成一个明确的子集**并登记为 C-128：
 *
 * | 类别     | 支持                                                                 |
 * | -------- | -------------------------------------------------------------------- |
 * | 字面量   | 数字、字符串（单/双引号）、`true` / `false` / `null`                 |
 * | 引用     | `inputs.*`、`variables.*`、`nodes.*`、`result.*`（另见 §「引用解析」）  |
 * | 比较     | `==` `!=` `>` `>=` `<` `<=`                                        |
 * | 逻辑     | `&&` `\|\|` `!`、括号 `( )`                                          |
 *
 * **没有**函数调用、算术、字符串拼接、正则——它们都不在契约里，
 * 不给它们是为了让"平台能执行什么"这件事**可枚举**。
 *
 * ## 为什么要有自己的词法层
 *
 * 平台**不引入** jq / jsonpath 解析器依赖（C-121）：那会让契约真源之外
 * 多出一套语法定义。而 DSL 的表达式又必须**在运行期**可求值（§3.3），
 * 所以这里手写一个几百行的递归下降解析器——它只认契约里出现过的形状。
 */

/** 词法单元的类别。 */
export type TokenKind = "ident" | "number" | "string" | "operator" | "punctuation" | "eof";

/** 一个词法单元。 */
export interface Token {
  readonly kind: TokenKind;
  /** 原文（字符串字面量是**去引号后**的内容）。 */
  readonly text: string;
  /** 数值字面量的值；其它类别为 `undefined`。 */
  readonly value?: number;
  /** 在源串中的起始下标（用于错误定位）。 */
  readonly position: number;
}

/** 表达式求值过程中的错误（语法错、引用不存在、路径不合法）。 */
export class ExpressionError extends Error {
  constructor(
    message: string,
    readonly position: number = 0,
  ) {
    super(message);
    this.name = "ExpressionError";
  }
}

/** 路径的一段。 */
export type PathSegment =
  | { readonly kind: "field"; readonly name: string }
  | { readonly kind: "index"; readonly index: number };

/** 表达式的抽象语法树。 */
export type Expression =
  | { readonly kind: "literal"; readonly value: unknown }
  | {
      readonly kind: "reference";
      readonly segments: readonly PathSegment[];
      readonly relative: boolean;
    }
  | { readonly kind: "not"; readonly operand: Expression }
  | {
      readonly kind: "binary";
      readonly operator: BinaryOperator;
      readonly left: Expression;
      readonly right: Expression;
    };

/** 二元运算符。 */
export type BinaryOperator = "==" | "!=" | ">" | ">=" | "<" | "<=" | "&&" | "||";

/** 多字符运算符（按长度降序匹配）。 */
const OPERATORS: readonly string[] = ["==", "!=", ">=", "<=", "&&", "||", ">", "<", "!"];

/** 标识符首字符。 */
const IDENT_START = /[A-Za-z_]/;

/** 标识符续字符。 */
const IDENT_PART = /[A-Za-z0-9_]/;

/**
 * 把表达式源码切成词法单元序列。
 *
 * @throws ExpressionError 出现无法识别的字符。
 */
export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < source.length) {
    const char = source[index] ?? "";
    if (isSpace(char)) {
      index += 1;
      continue;
    }
    if (IDENT_START.test(char)) {
      const start = index;
      index += 1;
      while (index < source.length && IDENT_PART.test(source[index] ?? "")) {
        index += 1;
      }
      tokens.push({ kind: "ident", text: source.slice(start, index), position: start });
      continue;
    }
    if (isDigit(char)) {
      const start = index;
      index += 1;
      while (index < source.length && isDigit(source[index] ?? "")) {
        index += 1;
      }
      if (source[index] === "." && isDigit(source[index + 1] ?? "")) {
        index += 1;
        while (index < source.length && isDigit(source[index] ?? "")) {
          index += 1;
        }
      }
      const text = source.slice(start, index);
      tokens.push({ kind: "number", text, value: Number(text), position: start });
      continue;
    }
    if (char === '"' || char === "'") {
      const start = index;
      const text = readStringLiteral(source, start, char);
      index = start + text.length + 2;
      tokens.push({ kind: "string", text, position: start });
      continue;
    }
    const operator = OPERATORS.find((candidate) => source.startsWith(candidate, index));
    if (operator !== undefined) {
      tokens.push({ kind: "operator", text: operator, position: index });
      index += operator.length;
      continue;
    }
    if (char === "." || char === "(" || char === ")" || char === "[" || char === "]") {
      tokens.push({ kind: "punctuation", text: char, position: index });
      index += 1;
      continue;
    }
    throw new ExpressionError(`表达式里有无法识别的字符 ${JSON.stringify(char)}`, index);
  }

  tokens.push({ kind: "eof", text: "", position: source.length });
  return tokens;
}

/** 读一个字符串字面量（返回**去引号后**的内容）。 */
function readStringLiteral(source: string, start: number, quote: string): string {
  let index = start + 1;
  let out = "";
  while (index < source.length) {
    const char = source[index] ?? "";
    if (char === "\\") {
      const next = source[index + 1] ?? "";
      out += next === "n" ? "\n" : next === "t" ? "\t" : next;
      index += 2;
      continue;
    }
    if (char === quote) {
      return out;
    }
    out += char;
    index += 1;
  }
  throw new ExpressionError("字符串字面量没有闭合", start);
}

/** 是否是空白。 */
function isSpace(char: string): boolean {
  return char === " " || char === "\t" || char === "\n" || char === "\r";
}

/** 是否是数字。 */
function isDigit(char: string): boolean {
  return char >= "0" && char <= "9";
}

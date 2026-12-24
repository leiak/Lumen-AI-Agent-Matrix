/**
 * 表达式**语法分析**（递归下降）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §3.2 / §3.3；C-128（方言子集）。
 *
 * ## 文法
 *
 * ```text
 * expression  := orExpr
 * orExpr      := andExpr ('||' andExpr)*
 * andExpr     := unary ('&&' unary)*
 * unary       := '!' unary | comparison
 * comparison  := primary (('=='|'!='|'>='|'<='|'>'|'<') primary)?
 * primary     := '(' expression ')' | literal | reference
 * literal     := number | string | 'true' | 'false' | 'null'
 * reference   := ('.' ident)? ('.' ident | '[' number ']')*
 * ```
 *
 * `reference` 的**首段**决定引用根：
 *
 * | 首段         | 根                                        |
 * | ------------ | ----------------------------------------- |
 * | `inputs`     | 入口参数（`run` 请求体的 `inputs`）       |
 * | `variables`  | 编排级变量（DSL 的 `variables`）          |
 * | `nodes`      | 已完成节点的输出（`nodes.<id>.output`）    |
 * | `result`     | 当前节点自己的原始产出                    |
 * | 其它 / 无首段 | **当前值**（jq `select` 里的元素）         |
 *
 * "当前值"这个根是 jq 的 `select(.approved)` 需要的：
 * `select` 的条件是在**每个元素**上求值的，没有"当前值"就没法表达。
 */

import {
  ExpressionError,
  tokenize,
  type BinaryOperator,
  type Expression,
  type PathSegment,
  type Token,
} from "./ast";

/** 引用根的名字（`inputs` / `variables` / `nodes` / `result` / 当前值）。 */
const KNOWN_ROOTS: ReadonlySet<string> = new Set(["inputs", "variables", "nodes", "result"]);

/** 解析器状态。 */
class Parser {
  private index = 0;

  constructor(private readonly tokens: readonly Token[]) {}

  /** 解析一个完整表达式。 */
  parse(): Expression {
    const expression = this.parseOr();
    const token = this.peek();
    if (token.kind !== "eof") {
      throw new ExpressionError(
        `表达式尾部有多余内容 ${JSON.stringify(token.text)}`,
        token.position,
      );
    }
    return expression;
  }

  /** `||`。 */
  private parseOr(): Expression {
    let left = this.parseAnd();
    for (;;) {
      const token = this.peek();
      if (!isOperator(token, "||")) {
        return left;
      }
      this.index += 1;
      left = { kind: "binary", operator: "||", left, right: this.parseAnd() };
    }
  }

  /** `&&`。 */
  private parseAnd(): Expression {
    let left = this.parseUnary();
    for (;;) {
      const token = this.peek();
      if (!isOperator(token, "&&")) {
        return left;
      }
      this.index += 1;
      left = { kind: "binary", operator: "&&", left, right: this.parseUnary() };
    }
  }

  /** `!` 与比较。 */
  private parseUnary(): Expression {
    const token = this.peek();
    if (isOperator(token, "!")) {
      this.index += 1;
      return { kind: "not", operand: this.parseUnary() };
    }
    return this.parseComparison();
  }

  /** 比较运算（至多一层，链式比较不支持）。 */
  private parseComparison(): Expression {
    const left = this.parsePrimary();
    const token = this.peek();
    if (token.kind !== "operator" || !isComparisonOperator(token.text)) {
      return left;
    }
    this.index += 1;
    return {
      kind: "binary",
      operator: token.text as BinaryOperator,
      left,
      right: this.parsePrimary(),
    };
  }

  /** 主项：字面量 / 引用 / 括号。 */
  private parsePrimary(): Expression {
    const token = this.peek();
    if (token.kind === "number" || token.kind === "string") {
      this.index += 1;
      return { kind: "literal", value: token.kind === "number" ? token.value : token.text };
    }
    if (token.kind === "ident") {
      const literal = readKeywordLiteral(token.text);
      if (literal !== undefined) {
        this.index += 1;
        return { kind: "literal", value: literal };
      }
      return this.parseReference();
    }
    if (token.kind === "punctuation" && token.text === ".") {
      return this.parseReference();
    }
    if (token.kind === "punctuation" && token.text === "(") {
      this.index += 1;
      const inner = this.parseOr();
      this.expect(")");
      return inner;
    }
    throw new ExpressionError(
      `表达式这里需要一个值，却遇到 ${JSON.stringify(token.text || "表达式结束")}`,
      token.position,
    );
  }

  /**
   * 解析一个引用。
   *
   * 首段是**已知根**时按根解析；以 `.` 开头时是"当前值"的相对路径
   * （jq `select` 的场景）；其它名字一律是**未知的根**——这是作者写错了，
   * 不是语法残缺，所以报错要说清楚是哪个名字不认识。
   */
  private parseReference(): Expression {
    const first = this.peek();
    if (first.kind === "ident") {
      if (!KNOWN_ROOTS.has(first.text)) {
        throw new ExpressionError(
          `表达式引用了未知的名字 ${JSON.stringify(first.text)}；可用的根是 inputs / variables / nodes / result`,
          first.position,
        );
      }
      this.index += 1;
      const segments: PathSegment[] = [{ kind: "field", name: first.text }];
      this.parsePathTail(segments);
      return { kind: "reference", segments, relative: false };
    }
    // 相对路径：`.foo` / `.foo.bar` / `.[0]`
    const segments: PathSegment[] = [];
    this.parsePathTail(segments);
    if (segments.length === 0) {
      throw new ExpressionError("表达式里出现了一个孤立的 `.`", first.position);
    }
    return { kind: "reference", segments, relative: true };
  }

  /** 解析路径的后续段（`.name` / `[n]`）。 */
  private parsePathTail(segments: PathSegment[]): void {
    for (;;) {
      const token = this.peek();
      if (token.kind === "punctuation" && token.text === ".") {
        const next = this.tokens[this.index + 1];
        if (next === undefined || next.kind !== "ident") {
          throw new ExpressionError("`.` 后面必须跟一个名字", token.position);
        }
        this.index += 2;
        segments.push({ kind: "field", name: next.text });
        continue;
      }
      if (token.kind === "punctuation" && token.text === "[") {
        const next = this.tokens[this.index + 1];
        if (next === undefined || next.kind !== "number") {
          throw new ExpressionError("`[` 后面必须是一个数字下标", token.position);
        }
        const closing = this.tokens[this.index + 2];
        if (closing === undefined || closing.kind !== "punctuation" || closing.text !== "]") {
          throw new ExpressionError("下标后面缺少 `]`", token.position);
        }
        this.index += 3;
        segments.push({ kind: "index", index: next.value ?? 0 });
        continue;
      }
      return;
    }
  }

  /** 消费一个标点。 */
  private expect(text: string): void {
    const token = this.peek();
    if (token.kind !== "punctuation" || token.text !== text) {
      throw new ExpressionError(`表达式缺少 ${JSON.stringify(text)}`, token.position);
    }
    this.index += 1;
  }

  /** 取当前词法单元。 */
  private peek(): Token {
    return this.tokens[this.index] ?? { kind: "eof", text: "", position: 0 };
  }
}

/**
 * 解析一段表达式源码。
 *
 * @throws ExpressionError 语法不合法。
 */
export function parseExpression(source: string): Expression {
  const trimmed = source.trim();
  if (trimmed === "") {
    throw new ExpressionError("表达式为空", 0);
  }
  return new Parser(tokenize(trimmed)).parse();
}

/** 是否是某个运算符。 */
function isOperator(token: Token, text: string): boolean {
  return token.kind === "operator" && token.text === text;
}

/** 是否是比较运算符。 */
function isComparisonOperator(text: string): boolean {
  return (
    text === "==" || text === "!=" || text === ">" || text === ">=" || text === "<" || text === "<="
  );
}

/**
 * 关键字字面量。
 *
 * `true` / `false` / `null` 在词法上是**标识符**，但在语法上是字面量——
 * 所以要在 `parsePrimary` 里先于引用判定，否则它们会被当成"引用根"，
 * 然后报出一个驴唇不对马嘴的错。
 *
 * @returns 字面量的值；不是关键字时返回 `undefined`。
 */
function readKeywordLiteral(text: string): boolean | null | undefined {
  if (text === "true") {
    return true;
  }
  if (text === "false") {
    return false;
  }
  if (text === "null") {
    return null;
  }
  return undefined;
}

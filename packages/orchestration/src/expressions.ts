/**
 * 编排 DSL 的**表达式静态分析**。
 *
 * 契约依据：`docs/contracts/orchestration.md` §3.2（表达式方言）与 §3.3（谁负责校验表达式）。
 *
 * ## 平台只做**静态可解析性**检查
 *
 * §3.3 的原文：表达式的**语法与求值由执行引擎负责**，schema 不校验表达式语法；
 * 平台只做三件事：
 *
 *   ① `{{ }}` 插值是否配对、是否为空；
 *   ② `inputs.x` / `variables.x` / `nodes.<id>.output.<key>` 引用的名字是否存在；
 *   ③ `jq` / `jsonpath` 表达式能否被解析器解析。
 *
 * **语义**正确性（类型是否匹配、路径是否有数据、jq 过滤结果是否为空）
 * **不在静态检查范围**，只在运行期暴露。
 *
 * ## ③ 的边界：结构级检查，不是完整 jq 解析器
 *
 * 平台**不引入 jq / jsonpath 的解析器依赖**——那会让编排内核背上
 * 两门与平台无关的第三方语法（并把它们带进 CI 的依赖审计范围）。
 * 平台做的是**结构级**检查：定界符与引号配平、JSONPath 根表达式的形状。
 *
 * 完整语义解析由**执行引擎**在运行期做（那才是真正解析 jq 的地方）。
 * 这条边界已登记为冲突裁决（见 `docs/conflict-ledger.md` 的 C-121）。
 */

/** 表达式里引用到的名字。 */
export interface ExpressionReference {
  /** 引用域：`inputs` / `variables` / `nodes`。 */
  readonly kind: "inputs" | "variables" | "nodes";
  /** 被引用的名字（`nodes` 域里是节点 id）。 */
  readonly name: string;
}

/** 表达式静态分析的结论。 */
export interface ExpressionAnalysis {
  /** 插值是否配对、且没有空插值。 */
  readonly interpolationOk: boolean;
  /** 插值层面的问题描述（`interpolationOk` 为 `true` 时为 `undefined`）。 */
  readonly interpolationProblem?: string;
  /** 引用到的全部名字（去重）。 */
  readonly references: readonly ExpressionReference[];
}

/** `inputs.<name>` / `variables.<name>` / `nodes.<id>` 的名字片段。 */
const IDENTIFIER = "[A-Za-z_][A-Za-z0-9_]*";

const INPUT_REFERENCE = new RegExp(`\\binputs\\.(${IDENTIFIER})`, "g");
const VARIABLE_REFERENCE = new RegExp(`\\bvariables\\.(${IDENTIFIER})`, "g");
const NODE_REFERENCE = new RegExp(`\\bnodes\\.(${IDENTIFIER})`, "g");

/** 收集一段文本里引用到的全部名字（去重、保持首次出现顺序）。 */
export function collectReferences(text: string): ExpressionReference[] {
  const found: ExpressionReference[] = [];
  const seen = new Set<string>();

  const push = (kind: ExpressionReference["kind"], name: string): void => {
    const key = `${kind}.${name}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    found.push({ kind, name });
  };

  for (const match of text.matchAll(INPUT_REFERENCE)) {
    if (match[1] !== undefined) {
      push("inputs", match[1]);
    }
  }
  for (const match of text.matchAll(VARIABLE_REFERENCE)) {
    if (match[1] !== undefined) {
      push("variables", match[1]);
    }
  }
  for (const match of text.matchAll(NODE_REFERENCE)) {
    if (match[1] !== undefined) {
      push("nodes", match[1]);
    }
  }
  return found;
}

/**
 * 检查 `{{ }}` 插值是否配对、是否为空。
 *
 * 规则（§3.3 ①）：
 *   - `{{` 必须有对应的 `}}`；
 *   - 插值内容**不得为空**（`{{ }}` 没有任何意义）；
 *   - 插值**不支持嵌套**（`{{ {{ x }} }}`）——方言里没有这个语法。
 */
export function checkInterpolation(text: string): {
  readonly ok: boolean;
  readonly problem?: string;
} {
  let cursor = 0;
  while (cursor < text.length) {
    const open = text.indexOf("{{", cursor);
    if (open === -1) {
      const stray = text.indexOf("}}", cursor);
      if (stray !== -1) {
        return { ok: false, problem: "存在没有配对的 `}}`" };
      }
      return { ok: true };
    }
    const close = text.indexOf("}}", open + 2);
    if (close === -1) {
      return { ok: false, problem: "存在没有配对的 `{{`" };
    }
    const inner = text.slice(open + 2, close);
    if (inner.includes("{{")) {
      return { ok: false, problem: "插值不支持嵌套" };
    }
    if (inner.trim() === "") {
      return { ok: false, problem: "插值内容为空" };
    }
    cursor = close + 2;
  }
  return { ok: true };
}

/** 一次性做完插值检查与引用收集。 */
export function analyzeExpression(text: string): ExpressionAnalysis {
  const interpolation = checkInterpolation(text);
  return {
    interpolationOk: interpolation.ok,
    ...(interpolation.problem === undefined ? {} : { interpolationProblem: interpolation.problem }),
    references: collectReferences(text),
  };
}

/** 定界符配平检查的结果。 */
interface BalanceResult {
  readonly ok: boolean;
  readonly problem?: string;
}

/**
 * 检查括号 / 引号是否配平。
 *
 * 这是 jq / jsonpath 的**结构级**检查（§3.3 ③ 的平台侧边界）。
 */
export function checkBalanced(text: string): BalanceResult {
  const openers: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const closers = new Set([")", "]", "}"]);
  const stack: string[] = [];
  let quote: '"' | "'" | undefined;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === undefined) {
      continue;
    }
    if (quote !== undefined) {
      if (char === "\\") {
        index += 1;
        continue;
      }
      if (char === quote) {
        quote = undefined;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (openers[char] !== undefined) {
      stack.push(char);
      continue;
    }
    if (closers.has(char)) {
      const top = stack.pop();
      if (top === undefined || openers[top] !== char) {
        return { ok: false, problem: `定界符 \`${char}\` 没有配对` };
      }
    }
  }

  if (quote !== undefined) {
    return { ok: false, problem: "字符串没有闭合" };
  }
  if (stack.length > 0) {
    return { ok: false, problem: `定界符 \`${stack[stack.length - 1]}\` 没有闭合` };
  }
  return { ok: true };
}

/**
 * JSONPath 表达式的结构级检查。
 *
 * JSONPath 的根必须是 `$`（`$.a.b`、`$['a']`、`$..b`）——
 * 根不是 `$` 的表达式在语义上就不是 JSONPath。
 */
export function checkJsonPathExpression(text: string): {
  readonly ok: boolean;
  readonly problem?: string;
} {
  const trimmed = text.trim();
  if (trimmed === "") {
    return { ok: false, problem: "jsonpath 表达式为空" };
  }
  if (!trimmed.startsWith("$")) {
    return { ok: false, problem: "jsonpath 表达式必须以 `$` 开头" };
  }
  return checkBalanced(trimmed);
}

/**
 * jq 程序的**结构级**检查。
 *
 * 只做"能不能被当成一个程序切开"层面的检查：非空、定界符配平、字符串闭合。
 * jq 的完整语法由执行引擎在运行期解析。
 */
export function checkJqExpression(text: string): {
  readonly ok: boolean;
  readonly problem?: string;
} {
  const trimmed = text.trim();
  if (trimmed === "") {
    return { ok: false, problem: "jq 表达式为空" };
  }
  return checkBalanced(trimmed);
}

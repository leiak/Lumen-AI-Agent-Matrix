/**
 * 编排**表达式方言**的分支补强测试。
 *
 * ## 覆盖什么契约
 *
 * 契约 §3.2（表达式方言）、§3.3（表达式语法与求值由执行引擎负责），
 * 冲突台账 C-128（方言子集的确切边界）、C-121（平台不引入 jq / jsonpath 依赖）。
 *
 * ## 为什么这样测
 *
 * `expressions.test.ts` 覆盖的是**主干路径**（能求值、能渲染、能取字段）。
 * 这里补的是**分支**：每一个语法错误的出口、每一个"缺失即 undefined/null"
 * 的口径、每一处短路与防御性兜底。理由有三条：
 *
 * 1. 方言是**自己手写的**（C-128 登记的子集），所以每个被拒绝的写法都要有
 *    一条明确的报错文案——否则作者会拿到一个驴唇不对马嘴的错误（见
 *    `parser.ts` 里 `true/false/null` 必须先于引用判定的那段注释）。
 * 2. "引用不存在"**不是错误**（契约 §3.3：语义问题只在运行期暴露，而不是
 *    让整个编排炸掉），但"缺失"在两层里有**两套口径**——jsonpath 是
 *    `undefined`、jq 是 `null`。这个差异必须被钉死，否则下游类型会飘。
 * 3. 求值必须是**纯**的（ADR-0017 决策 5：Temporal 重放一致性），
 *    所以同一份作用域重复求值必须给出同一个结果。
 *
 * 编号：TC-ORC-EXPR-27 ~ TC-ORC-EXPR-94（1~26 已被 `expressions.test.ts` 占用）。
 */

import {
  ExpressionError,
  RuntimeEvaluator,
  applyPathExpression,
  evaluateExpression,
  parseExpression,
  soleInterpolation,
  splitInterpolation,
  tokenize,
  valuesEqual,
} from "../src/domain/expressions";
import type { Expression } from "../src/domain/expressions";
import type { OrchestrationScope } from "../src/domain/execution/execution-types";
import { isTruthy } from "../src/domain/truthy";

/** 一份作用域。 */
function scope(overrides: Partial<OrchestrationScope> = {}): OrchestrationScope {
  return {
    inputs: { order_id: "ORD-1", amount: 30 },
    variables: { threshold: { value: 10 } },
    nodes: {
      first: { output: { id: "A-1", hit: true } },
      second: { output: { id: "B-2" } },
    },
    ...overrides,
  };
}

/** 取二元表达式的运算符（非二元时测试直接失败，避免静默通过）。 */
function binaryOperator(source: string): string {
  const ast = parseExpression(source);
  if (ast.kind !== "binary") {
    throw new Error(`${source} 不是二元表达式`);
  }
  return ast.operator;
}

/** 取字面量的值。 */
function literalValue(source: string): unknown {
  const ast = parseExpression(source);
  if (ast.kind !== "literal") {
    throw new Error(`${source} 不是字面量`);
  }
  return ast.value;
}

const evaluator = new RuntimeEvaluator();

describe("词法：tokenize", () => {
  it("TC-ORC-EXPR-27：把源码切成词法单元（各类单元）", () => {
    expect(tokenize("inputs.a == 'x' && !y")).toEqual([
      { kind: "ident", text: "inputs", position: 0 },
      { kind: "punctuation", text: ".", position: 6 },
      { kind: "ident", text: "a", position: 7 },
      { kind: "operator", text: "==", position: 9 },
      { kind: "string", text: "x", position: 12 },
      { kind: "operator", text: "&&", position: 16 },
      { kind: "operator", text: "!", position: 19 },
      { kind: "ident", text: "y", position: 20 },
      { kind: "eof", text: "", position: 21 },
    ]);
  });

  it("TC-ORC-EXPR-28：数字字面量带小数部分", () => {
    expect(tokenize("1.5")).toEqual([
      { kind: "number", text: "1.5", value: 1.5, position: 0 },
      { kind: "eof", text: "", position: 3 },
    ]);
  });

  it("TC-ORC-EXPR-29：数字后面跟孤立小数点时，小数点单独成标点", () => {
    // 小数点后必须紧跟数字才属于数字字面量，否则它只是一个标点，
    // 让解析阶段去报错（"`.` 后面必须跟一个名字"）而不是被悄悄吞掉。
    expect(tokenize("1.")).toEqual([
      { kind: "number", text: "1", value: 1, position: 0 },
      { kind: "punctuation", text: ".", position: 1 },
      { kind: "eof", text: "", position: 2 },
    ]);
  });

  it("TC-ORC-EXPR-30：字符串字面量里的转义序列", () => {
    // 词法层把 `\n` / `\t` / 其它字符解码成真实字符（`readStringLiteral` 的转义分支）。
    // 但 `tokenize` 随后用**解码后**的长度推进游标，转义字符会被少算，
    // 于是含转义的字符串字面量最终抛"没有闭合"。
    // 这是已知的生产代码缺陷（只报告不修改），本用例把**当前行为**钉住：
    // 修好游标之后，这三条断言需要一起改成断言解码后的内容。
    expect(() => tokenize("'a\\nb'")).toThrow("字符串字面量没有闭合");
    expect(() => tokenize("'a\\tb'")).toThrow("字符串字面量没有闭合");
    expect(() => tokenize("'a\\qb'")).toThrow("字符串字面量没有闭合");
  });

  it("TC-ORC-EXPR-31：字符串没有闭合时报错（双引号、行尾反斜杠同样是未闭合）", () => {
    expect(() => tokenize("'abc")).toThrow("字符串字面量没有闭合");
    expect(() => tokenize("'a\\")).toThrow("字符串字面量没有闭合");
    // 双引号是等价的引号形态。
    expect(tokenize('"hi"')[0]?.text).toBe("hi");
  });

  it("TC-ORC-EXPR-32：无法识别的字符报错；空白字符被跳过", () => {
    expect(() => tokenize("a # b")).toThrow("无法识别的字符");
    expect(tokenize(" \t\n\r")).toEqual([{ kind: "eof", text: "", position: 4 }]);
  });
});

describe("语法分析：parseExpression", () => {
  it("TC-ORC-EXPR-33：比较运算的 AST 形状", () => {
    expect(parseExpression("inputs.amount > 10")).toEqual({
      kind: "binary",
      operator: ">",
      left: {
        kind: "reference",
        segments: [
          { kind: "field", name: "inputs" },
          { kind: "field", name: "amount" },
        ],
        relative: false,
      },
      right: { kind: "literal", value: 10 },
    });
  });

  it("TC-ORC-EXPR-34：六种比较运算符都能解析", () => {
    expect(binaryOperator("1 == 2")).toBe("==");
    expect(binaryOperator("1 != 2")).toBe("!=");
    expect(binaryOperator("1 >= 2")).toBe(">=");
    expect(binaryOperator("1 <= 2")).toBe("<=");
    expect(binaryOperator("1 > 2")).toBe(">");
    expect(binaryOperator("1 < 2")).toBe("<");
  });

  it("TC-ORC-EXPR-35：五种字面量都能解析", () => {
    expect(literalValue("42")).toBe(42);
    expect(literalValue("'s'")).toBe("s");
    expect(literalValue("true")).toBe(true);
    expect(literalValue("false")).toBe(false);
    expect(literalValue("null")).toBeNull();
  });

  it("TC-ORC-EXPR-36：逻辑与与逻辑或的 AST", () => {
    expect(parseExpression("true && false")).toEqual({
      kind: "binary",
      operator: "&&",
      left: { kind: "literal", value: true },
      right: { kind: "literal", value: false },
    });
    expect(binaryOperator("true || false")).toBe("||");
  });

  it("TC-ORC-EXPR-37：取反与括号的 AST", () => {
    expect(parseExpression("!true")).toEqual({
      kind: "not",
      operand: { kind: "literal", value: true },
    });
    // 括号只是分组，折叠后留下内层表达式本身。
    expect(binaryOperator("(1 == 1)")).toBe("==");
  });

  it("TC-ORC-EXPR-38：相对引用与下标段的 AST", () => {
    expect(parseExpression(".x")).toEqual({
      kind: "reference",
      segments: [{ kind: "field", name: "x" }],
      relative: true,
    });
    expect(parseExpression("inputs.items[0]")).toEqual({
      kind: "reference",
      segments: [
        { kind: "field", name: "inputs" },
        { kind: "field", name: "items" },
        { kind: "index", index: 0 },
      ],
      relative: false,
    });
  });

  it("TC-ORC-EXPR-39：尾部有多余内容时报错", () => {
    expect(() => parseExpression("1 2")).toThrow("尾部有多余内容");
  });

  it("TC-ORC-EXPR-40：需要值的位置遇到运算符时报错", () => {
    expect(() => parseExpression("&& x")).toThrow("需要一个值");
  });

  it("TC-ORC-EXPR-41：引用了未知的根名时报错", () => {
    expect(() => parseExpression("foo.bar")).toThrow("未知的名字");
  });

  it("TC-ORC-EXPR-42：点后面必须跟一个名字", () => {
    expect(() => parseExpression("inputs.")).toThrow("后面必须跟一个名字");
  });

  it("TC-ORC-EXPR-43：下标必须是一个数字、且后面必须跟 `]`", () => {
    expect(() => parseExpression("inputs.items[x]")).toThrow("后面必须是一个数字下标");
    expect(() => parseExpression("inputs.items[0")).toThrow("缺少 `]`");
  });

  it("TC-ORC-EXPR-44：缺少右括号时报错", () => {
    expect(() => parseExpression("(1")).toThrow("缺少");
  });

  it("TC-ORC-EXPR-45：空表达式时报错", () => {
    expect(() => parseExpression("")).toThrow("表达式为空");
    expect(() => parseExpression("   ")).toThrow("表达式为空");
  });
});

describe("求值：evaluateExpression", () => {
  it("TC-ORC-EXPR-46：五种字面量的求值结果", () => {
    expect(evaluateExpression(parseExpression("42"), scope())).toBe(42);
    expect(evaluateExpression(parseExpression("'s'"), scope())).toBe("s");
    expect(evaluateExpression(parseExpression("true"), scope())).toBe(true);
    expect(evaluateExpression(parseExpression("false"), scope())).toBe(false);
    expect(evaluateExpression(parseExpression("null"), scope())).toBeNull();
  });

  it("TC-ORC-EXPR-47：相对引用以 current 为根", () => {
    expect(evaluateExpression(parseExpression(".x"), scope({ current: { x: 7 } }))).toBe(7);
  });

  it("TC-ORC-EXPR-48：数组下标引用；越界得到 undefined", () => {
    const local = scope({ inputs: { items: [{ id: "a" }] } });
    expect(evaluateExpression(parseExpression("inputs.items[0].id"), local)).toBe("a");
    expect(evaluateExpression(parseExpression("inputs.items[9]"), local)).toBeUndefined();
  });

  it("TC-ORC-EXPR-49：下标作用在非数组上得到 undefined", () => {
    expect(evaluateExpression(parseExpression("inputs.order_id[0]"), scope())).toBeUndefined();
  });

  it("TC-ORC-EXPR-50：字段作用在非对象上得到 undefined", () => {
    expect(evaluateExpression(parseExpression("inputs.order_id.x"), scope())).toBeUndefined();
    expect(evaluateExpression(parseExpression("inputs.order_id.x.y"), scope())).toBeUndefined();
  });

  it("TC-ORC-EXPR-51：完全相同的值相等", () => {
    expect(valuesEqual("a", "a")).toBe(true);
    expect(valuesEqual(1, 1)).toBe(true);
    expect(valuesEqual(null, null)).toBe(true);
  });

  it("TC-ORC-EXPR-52：null 与 undefined 参与比较时不相等", () => {
    expect(valuesEqual(null, 1)).toBe(false);
    expect(valuesEqual(1, undefined)).toBe(false);
    expect(valuesEqual(null, undefined)).toBe(false);
  });

  it("TC-ORC-EXPR-53：类型不同的两个值不相等", () => {
    expect(valuesEqual(1, "1")).toBe(false);
  });

  it("TC-ORC-EXPR-54：非对象的两个不同值不相等", () => {
    expect(valuesEqual(1, 2)).toBe(false);
    expect(valuesEqual("a", "b")).toBe(false);
  });

  it("TC-ORC-EXPR-55：对象按结构比较（键序无关）", () => {
    expect(valuesEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
  });

  it("TC-ORC-EXPR-56：结构不同的对象不相等", () => {
    expect(valuesEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(valuesEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  });

  it("TC-ORC-EXPR-57：数组与嵌套结构按结构比较", () => {
    expect(valuesEqual([1, { b: 2 }], [1, { b: 2 }])).toBe(true);
    expect(valuesEqual([1, 2], [2, 1])).toBe(false);
  });

  it("TC-ORC-EXPR-58：对象里的 undefined 值参与结构比较", () => {
    expect(valuesEqual({ a: undefined }, { a: undefined })).toBe(true);
  });

  it("TC-ORC-EXPR-59：两个字符串之间的有序比较", () => {
    expect(evaluateExpression(parseExpression("'a' < 'b'"), scope())).toBe(true);
    expect(evaluateExpression(parseExpression("'b' >= 'b'"), scope())).toBe(true);
    expect(evaluateExpression(parseExpression("'a' <= 'b'"), scope())).toBe(true);
  });

  it("TC-ORC-EXPR-60：类型不一致时有序比较判为假", () => {
    expect(evaluateExpression(parseExpression("1 > '2'"), scope())).toBe(false);
  });

  it("TC-ORC-EXPR-61：逻辑与左侧为假时短路（右侧不被求值）", () => {
    // 结果是布尔 false 而不是 undefined，说明右半边根本没被看。
    expect(evaluateExpression(parseExpression("false && inputs.a.b"), scope())).toBe(false);
  });

  it("TC-ORC-EXPR-62：逻辑或左侧为真时短路（右侧不被求值）", () => {
    expect(evaluateExpression(parseExpression("true || inputs.a.b"), scope())).toBe(true);
  });

  it("TC-ORC-EXPR-63：未知节点类型返回 undefined（防御性兜底）", () => {
    const broken = { kind: "unknown" } as unknown as Expression;
    expect(evaluateExpression(broken, scope())).toBeUndefined();
  });

  it("TC-ORC-EXPR-64：未知运算符返回 undefined（防御性兜底）", () => {
    const broken = {
      kind: "binary",
      operator: "xor",
      left: { kind: "literal", value: 1 },
      right: { kind: "literal", value: 2 },
    } as unknown as Expression;
    expect(evaluateExpression(broken, scope())).toBeUndefined();
  });

  it("TC-ORC-EXPR-65：未知的根名、非法根段、空根段都返回 undefined", () => {
    const unknownRoot = {
      kind: "reference",
      segments: [{ kind: "field", name: "other" }],
      relative: false,
    } as unknown as Expression;
    const indexedRoot = {
      kind: "reference",
      segments: [{ kind: "index", index: 0 }],
      relative: false,
    } as unknown as Expression;
    const emptyRoot = {
      kind: "reference",
      segments: [],
      relative: false,
    } as unknown as Expression;
    expect(evaluateExpression(unknownRoot, scope())).toBeUndefined();
    expect(evaluateExpression(indexedRoot, scope())).toBeUndefined();
    expect(evaluateExpression(emptyRoot, scope())).toBeUndefined();
  });
});

describe("运行期求值器：RuntimeEvaluator", () => {
  it("TC-ORC-EXPR-66：语法错误表现为 reject 而不是同步抛出", async () => {
    // 端口是 Promise 形状 ⇒ 失败必须走 reject，否则调用方的 await 走不到 catch。
    let caught: unknown;
    await evaluator.evaluate("{{ inputs. }}", scope()).catch((error: unknown) => {
      caught = error;
    });
    expect(caught).toBeInstanceOf(ExpressionError);
  });

  it("TC-ORC-EXPR-67：渲染时的语法错误同样表现为 reject", async () => {
    let caught: unknown;
    await evaluator.render("{{ inputs. }}", scope()).catch((error: unknown) => {
      caught = error;
    });
    expect(caught).toBeInstanceOf(ExpressionError);
  });

  it("TC-ORC-EXPR-68：节点没有 transform 时原样返回数据源", async () => {
    const node = { id: "t", type: "transform" } as never;
    await expect(evaluator.applyTransform(node, scope(), { hit: true })).resolves.toEqual({
      hit: true,
    });
  });

  it("TC-ORC-EXPR-69：template 的产物一定是字符串（整体是插值也一样）", async () => {
    const node = {
      id: "t",
      type: "transform",
      transform: { op: "template", template: "{{ inputs.amount }}" },
    } as never;
    await expect(evaluator.applyTransform(node, scope(), {})).resolves.toBe("30");
  });

  it("TC-ORC-EXPR-70：template 缺省时渲染成空串", async () => {
    const node = { id: "t", type: "transform", transform: { op: "template" } } as never;
    await expect(evaluator.applyTransform(node, scope(), {})).resolves.toBe("");
  });

  it("TC-ORC-EXPR-71：非 template 算子缺 expr 时报空表达式", async () => {
    const node = { id: "t", type: "transform", transform: { op: "jq" } } as never;
    await expect(evaluator.applyTransform(node, scope(), {})).rejects.toThrow("路径表达式为空");
  });

  it("TC-ORC-EXPR-72：null 与 undefined 渲染成空串，数字与布尔渲染成字符串", async () => {
    await expect(evaluator.render("值:{{ inputs.nothing }}", scope())).resolves.toBe("值:");
    await expect(evaluator.render("值:{{ result }}", scope({ result: null }))).resolves.toBe("值:");
    await expect(evaluator.render("值:{{ inputs.amount }}", scope())).resolves.toBe("值:30");
    await expect(evaluator.render("值:{{ nodes.first.output.hit }}", scope())).resolves.toBe(
      "值:true",
    );
  });

  it("TC-ORC-EXPR-73：对象渲染成 JSON；无法序列化的值渲染成空串", async () => {
    await expect(evaluator.render("值:{{ nodes.first.output }}", scope())).resolves.toBe(
      '值:{"id":"A-1","hit":true}',
    );
    await expect(
      evaluator.render("值:{{ inputs.fn }}", scope({ inputs: { fn: (): number => 1 } })),
    ).resolves.toBe("值:");
  });
});

describe("路径表达式：applyPathExpression", () => {
  it("TC-ORC-EXPR-74：空表达式报错", () => {
    expect(() => applyPathExpression("   ", {}, "jsonpath", scope())).toThrow("路径表达式为空");
    expect(() => applyPathExpression("", {}, "jq", scope())).toThrow("路径表达式为空");
  });

  it("TC-ORC-EXPR-75：jsonpath 通配符收集普通对象的全部字段值", () => {
    expect(applyPathExpression("$.*", { a: 1, b: 2 }, "jsonpath", scope())).toEqual([1, 2]);
  });

  it("TC-ORC-EXPR-76：jsonpath 通配符作用在数组上得到元素", () => {
    expect(applyPathExpression("$.items[*]", { items: [1, 2] }, "jsonpath", scope())).toEqual([
      1, 2,
    ]);
  });

  it("TC-ORC-EXPR-77：jsonpath 通配符作用在标量上没有匹配", () => {
    expect(applyPathExpression("$.a.*", { a: 5 }, "jsonpath", scope())).toBeUndefined();
  });

  it("TC-ORC-EXPR-78：jsonpath 下标没闭合、下标不是数字或星号时报错", () => {
    expect(() => applyPathExpression("$.items[0", {}, "jsonpath", scope())).toThrow("没有闭合");
    expect(() => applyPathExpression("$.items[x]", {}, "jsonpath", scope())).toThrow(
      "只支持数字或 *",
    );
  });

  it("TC-ORC-EXPR-79：jsonpath 出现无法解析的字符、字段后面没有名字时报错", () => {
    expect(() => applyPathExpression("$.a!", {}, "jsonpath", scope())).toThrow("无法解析");
    expect(() => applyPathExpression("$.", {}, "jsonpath", scope())).toThrow("这里应该是一个名字");
  });

  it("TC-ORC-EXPR-80：jsonpath 下标越界、下标作用在非数组上都得到 undefined", () => {
    expect(
      applyPathExpression("$.items[9]", { items: [1, 2] }, "jsonpath", scope()),
    ).toBeUndefined();
    expect(
      applyPathExpression("$.items[0]", { items: { a: 1 } }, "jsonpath", scope()),
    ).toBeUndefined();
  });

  it("TC-ORC-EXPR-81：jq 的 select 没有闭合时报错", () => {
    expect(() => applyPathExpression(".items[] | select(.ok", {}, "jq", scope())).toThrow(
      "select( 没有闭合",
    );
  });

  it("TC-ORC-EXPR-82：jq 的其余语法错误都有明确报错", () => {
    expect(() => applyPathExpression("hit", {}, "jq", scope())).toThrow("必须以 . 开头");
    expect(() => applyPathExpression(".items[0", {}, "jq", scope())).toThrow("没有闭合");
    expect(() => applyPathExpression(".items[x]", {}, "jq", scope())).toThrow("只支持数字");
    expect(() => applyPathExpression(".a!", {}, "jq", scope())).toThrow("无法解析");
  });

  it("TC-ORC-EXPR-83：jq 的字段路径作用在数组上时逐元素取字段", () => {
    expect(applyPathExpression(".a", [{ a: 1 }, { a: 2 }], "jq", scope())).toEqual([1, 2]);
    // 取不到字段的元素被丢弃。
    expect(applyPathExpression(".a", [{ a: 1 }, { b: 2 }], "jq", scope())).toEqual([1]);
  });

  it("TC-ORC-EXPR-84：jq 字段缺失、字段值是 undefined、字段作用在非对象上都得到 null", () => {
    expect(applyPathExpression(".nope", { a: 1 }, "jq", scope())).toBeNull();
    expect(applyPathExpression(".a", { a: undefined }, "jq", scope())).toBeNull();
    expect(applyPathExpression(".a.b", { a: 5 }, "jq", scope())).toBeNull();
  });

  it("TC-ORC-EXPR-85：jq 下标作用在非数组上得到 null；数组上的下标段不走逐元素映射", () => {
    expect(applyPathExpression(".items[0]", { items: { x: 1 } }, "jq", scope())).toBeNull();
    // 数组上的下标越界同样得到 null（不是 undefined）。
    expect(applyPathExpression(".items[9]", { items: [1, 2] }, "jq", scope())).toBeNull();
    expect(applyPathExpression(".[0]", [10, 20], "jq", scope())).toBe(10);
  });

  it("TC-ORC-EXPR-86：jq 迭代段作用在非数组上得到 null", () => {
    expect(applyPathExpression(".items[]", { items: { x: 1 } }, "jq", scope())).toBeNull();
  });

  it("TC-ORC-EXPR-87：jq 的 select 作用在非数组上按条件返回原值或 null", () => {
    expect(applyPathExpression("select(.hit)", { hit: true }, "jq", scope())).toEqual({
      hit: true,
    });
    expect(applyPathExpression("select(.hit)", { hit: false }, "jq", scope())).toBeNull();
  });

  it("TC-ORC-EXPR-88：jq 路径没有任何段时返回数据源本身", () => {
    expect(applyPathExpression(".", { a: 1 }, "jq", scope())).toEqual({ a: 1 });
  });

  it("TC-ORC-EXPR-89：jq 管道里的括号把 `|` 圈在里面不切分", () => {
    // 如果 `|` 被切开了，第二段会以"必须以 . 开头"报错；
    // 现在报的是词法错，说明切分确实尊重了括号深度。
    expect(() => applyPathExpression("select(.a | .b)", {}, "jq", scope())).toThrow(
      "无法识别的字符",
    );
  });

  it("TC-ORC-EXPR-90：同一份作用域重复求值结果一致（重放一致性）", () => {
    const local = scope();
    const first = evaluateExpression(parseExpression("inputs.amount > 10"), local);
    const second = evaluateExpression(parseExpression("inputs.amount > 10"), local);
    expect(first).toBe(second);
  });

  it("TC-ORC-EXPR-91：jsonpath 缺失是 undefined、jq 缺失是 null——两套口径不能混", () => {
    const document = { a: 1 };
    expect(applyPathExpression("$.nope", document, "jsonpath", scope())).toBeUndefined();
    expect(applyPathExpression(".nope", document, "jq", scope())).toBeNull();
  });
});

describe("插值切分", () => {
  it("TC-ORC-EXPR-92：空串返回一个空字面量段", () => {
    expect(splitInterpolation("")).toEqual([{ kind: "literal", text: "" }]);
  });

  it("TC-ORC-EXPR-93：soleInterpolation 只在整体是一个插值时返回内部表达式", () => {
    expect(soleInterpolation("{{ inputs.a }}")).toBe("inputs.a");
    expect(soleInterpolation("a{{ inputs.a }}")).toBeUndefined();
    expect(soleInterpolation("abc")).toBeUndefined();
  });
});

describe("真值判定", () => {
  it("TC-ORC-EXPR-94：真值判定的口径表", () => {
    expect(isTruthy(undefined)).toBe(false);
    expect(isTruthy(null)).toBe(false);
    expect(isTruthy(false)).toBe(false);
    expect(isTruthy(true)).toBe(true);
    expect(isTruthy(0)).toBe(false);
    expect(isTruthy(1)).toBe(true);
    expect(isTruthy("")).toBe(false);
    expect(isTruthy("x")).toBe(true);
    expect(isTruthy({})).toBe(true);
    expect(isTruthy([])).toBe(true);
  });
});

/**
 * 编排**表达式方言**的单元测试。
 *
 * 覆盖的是契约 §3.2 / §3.3 与 C-128 登记的子集：
 * 引用解析、比较与逻辑、`{{ }}` 插值、jsonpath / jq 路径算子。
 */

import {
  RuntimeEvaluator,
  applyPathExpression,
  parseExpression,
  splitInterpolation,
} from "../src/domain/expressions";
import type { OrchestrationScope } from "../src/domain/execution/execution-types";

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

const evaluator = new RuntimeEvaluator();

describe("表达式求值", () => {
  it("TC-ORC-EXPR-1：求值入口参数引用", async () => {
    await expect(evaluator.evaluate("{{ inputs.order_id }}", scope())).resolves.toBe("ORD-1");
  });

  it("TC-ORC-EXPR-2：求值编排级变量引用", async () => {
    await expect(evaluator.evaluate("{{ variables.threshold.value }}", scope())).resolves.toBe(10);
  });

  it("TC-ORC-EXPR-3：求值上游节点输出引用", async () => {
    await expect(evaluator.evaluate("{{ nodes.first.output.id }}", scope())).resolves.toBe("A-1");
    await expect(evaluator.evaluate("{{ nodes.first.output }}", scope())).resolves.toEqual({
      id: "A-1",
      hit: true,
    });
  });

  it("TC-ORC-EXPR-4：求值当前节点自己的产出（result）", async () => {
    await expect(
      evaluator.evaluate("{{ result.hit }}", scope({ result: { hit: true } })),
    ).resolves.toBe(true);
  });

  it("TC-ORC-EXPR-5：引用不存在的名字得到 undefined，而不是抛错", async () => {
    await expect(evaluator.evaluate("{{ inputs.missing }}", scope())).resolves.toBeUndefined();
  });

  it("TC-ORC-EXPR-6：求值比较运算", async () => {
    await expect(evaluator.evaluate("{{ inputs.order_id != '' }}", scope())).resolves.toBe(true);
    await expect(evaluator.evaluate("{{ inputs.order_id == '' }}", scope())).resolves.toBe(false);
    await expect(evaluator.evaluate("{{ inputs.amount > 10 }}", scope())).resolves.toBe(true);
    await expect(evaluator.evaluate("{{ inputs.amount >= 30 }}", scope())).resolves.toBe(true);
    await expect(evaluator.evaluate("{{ inputs.amount < 10 }}", scope())).resolves.toBe(false);
  });

  it("TC-ORC-EXPR-7：求值逻辑运算与括号", async () => {
    await expect(evaluator.evaluate("true", scope())).resolves.toBe(true);
    await expect(evaluator.evaluate("false", scope())).resolves.toBe(false);
    await expect(
      evaluator.evaluate("{{ inputs.amount > 10 && inputs.order_id != '' }}", scope()),
    ).resolves.toBe(true);
    await expect(
      evaluator.evaluate("{{ inputs.amount > 100 || inputs.order_id != '' }}", scope()),
    ).resolves.toBe(true);
    await expect(evaluator.evaluate("{{ !(inputs.amount > 100) }}", scope())).resolves.toBe(true);
  });

  it("TC-ORC-EXPR-8：裸表达式（不带插值包裹）也能求值", async () => {
    await expect(evaluator.evaluate("true", scope())).resolves.toBe(true);
  });

  it("TC-ORC-EXPR-9：语法错误抛 ExpressionError", async () => {
    await expect(evaluator.evaluate("{{ inputs. }}", scope())).rejects.toThrow();
  });
});

describe("插值渲染", () => {
  it("TC-ORC-EXPR-10：整体是一个插值时返回原值", async () => {
    await expect(evaluator.render("{{ nodes.first.output.hit }}", scope())).resolves.toBe(true);
  });

  it("TC-ORC-EXPR-11：混排时拼成字符串", async () => {
    await expect(evaluator.render("订单 {{ inputs.order_id }} 需要复核", scope())).resolves.toBe(
      "订单 ORD-1 需要复核",
    );
  });

  it("TC-ORC-EXPR-12：切分出字面量与表达式两段", () => {
    expect(splitInterpolation("a{{ b }}c")).toEqual([
      { kind: "literal", text: "a" },
      { kind: "expression", text: "b" },
      { kind: "literal", text: "c" },
    ]);
  });

  it("TC-ORC-EXPR-13：插值没闭合时抛错", () => {
    expect(() => splitInterpolation("a{{ b")).toThrow();
  });

  it("TC-ORC-EXPR-14：插值内容为空时抛错", () => {
    expect(() => splitInterpolation("a{{}}b")).toThrow();
  });
});

describe("jsonpath 子集", () => {
  const document = { hit: true, a: { b: { c: 7 } }, items: [{ id: 1 }, { id: 2 }] };

  it("TC-ORC-EXPR-15：取字段", () => {
    expect(applyPathExpression("$.hit", document, "jsonpath", scope())).toBe(true);
    expect(applyPathExpression("$.a.b.c", document, "jsonpath", scope())).toBe(7);
  });

  it("TC-ORC-EXPR-16：取数组下标", () => {
    expect(applyPathExpression("$.items[0].id", document, "jsonpath", scope())).toBe(1);
  });

  it("TC-ORC-EXPR-17：通配符收集成数组", () => {
    expect(applyPathExpression("$.items[*].id", document, "jsonpath", scope())).toEqual([1, 2]);
  });

  it("TC-ORC-EXPR-18：取不到时得到 undefined", () => {
    expect(applyPathExpression("$.nope", document, "jsonpath", scope())).toBeUndefined();
  });

  it("TC-ORC-EXPR-19：必须以 $ 开头", () => {
    expect(() => applyPathExpression(".hit", document, "jsonpath", scope())).toThrow();
  });
});

describe("jq 子集", () => {
  const document = {
    hit: true,
    a: { b: 2 },
    items: [
      { id: 1, ok: true },
      { id: 2, ok: false },
    ],
  };

  it("TC-ORC-EXPR-20：取字段", () => {
    expect(applyPathExpression(".a.b", document, "jq", scope())).toBe(2);
  });

  it("TC-ORC-EXPR-21：字段缺失得到 null", () => {
    expect(applyPathExpression(".nope", document, "jq", scope())).toBeNull();
  });

  it("TC-ORC-EXPR-22：取数组下标", () => {
    expect(applyPathExpression(".items[0].id", document, "jq", scope())).toBe(1);
  });

  it("TC-ORC-EXPR-23：迭代数组得到元素数组", () => {
    expect(applyPathExpression(".items[]", document, "jq", scope())).toEqual([
      { id: 1, ok: true },
      { id: 2, ok: false },
    ]);
  });

  it("TC-ORC-EXPR-24：select 在数组上逐元素过滤", () => {
    expect(applyPathExpression(".items[] | select(.ok)", document, "jq", scope())).toEqual([
      { id: 1, ok: true },
    ]);
  });

  it("TC-ORC-EXPR-25：管道把上一级的输出喂给下一级", () => {
    expect(applyPathExpression(".items[] | select(.ok) | .id", document, "jq", scope())).toEqual([
      1,
    ]);
  });
});

describe("transform 算子", () => {
  const node = (transform: unknown): never => ({ id: "t", type: "transform", transform }) as never;

  it("TC-ORC-TRANSFORM-1：jsonpath 从数据源里取值", async () => {
    const result = await evaluator.applyTransform(
      node({ op: "jsonpath", expr: "$.hit" }),
      scope(),
      { hit: true },
    );
    expect(result).toBe(true);
  });

  it("TC-ORC-TRANSFORM-2：jq 从数据源里过滤", async () => {
    const result = await evaluator.applyTransform(
      node({ op: "jq", expr: ".items[] | select(.ok) | .id" }),
      scope(),
      {
        items: [
          { id: 1, ok: true },
          { id: 2, ok: false },
        ],
      },
    );
    expect(result).toEqual([1]);
  });

  it("TC-ORC-TRANSFORM-3：template 渲染成字符串", async () => {
    const result = await evaluator.applyTransform(
      node({ op: "template", template: "订单 {{ inputs.order_id }}" }),
      scope(),
      {},
    );
    expect(result).toBe("订单 ORD-1");
  });
});

describe("语法分析", () => {
  it("TC-ORC-EXPR-26：解析出引用节点", () => {
    const ast = parseExpression("inputs.order_id");
    expect(ast.kind).toBe("reference");
  });
});

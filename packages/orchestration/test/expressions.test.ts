/**
 * 编排 DSL 表达式静态分析的单元测试。
 *
 * 真源：`docs/contracts/orchestration.md` §3.2（表达式方言）、§3.3（平台只做静态可解析性）。
 */

import {
  analyzeExpression,
  checkInterpolation,
  checkJqExpression,
  checkJsonPathExpression,
  collectReferences,
} from "@agentvisor/orchestration";

describe("collectReferences", () => {
  it("抽取 inputs / variables / nodes 三类引用", () => {
    const references = collectReferences(
      "{{ inputs.order_id }} {{ variables.region }} {{ nodes.start.output.score }}",
    );
    expect(references).toEqual([
      { kind: "inputs", name: "order_id" },
      { kind: "variables", name: "region" },
      { kind: "nodes", name: "start" },
    ]);
  });

  it("重复引用只保留一次", () => {
    const references = collectReferences("{{ inputs.a }} {{ inputs.a }}");
    expect(references).toHaveLength(1);
  });

  it("非引用文本不产生引用", () => {
    expect(collectReferences("普通文本")).toEqual([]);
  });
});

describe("checkInterpolation", () => {
  it("配对的插值通过", () => {
    expect(checkInterpolation("{{ inputs.a }}").ok).toBe(true);
  });

  it("没有配对的 {{ 被拒", () => {
    const result = checkInterpolation("{{ inputs.a ");
    expect(result.ok).toBe(false);
    expect(result.problem).toContain("{{");
  });

  it("没有配对的 }} 被拒", () => {
    expect(checkInterpolation("inputs.a }}").ok).toBe(false);
  });

  it("空插值被拒", () => {
    const result = checkInterpolation("{{ }}");
    expect(result.ok).toBe(false);
    expect(result.problem).toContain("空");
  });

  it("嵌套插值被拒（方言里没有这个语法）", () => {
    expect(checkInterpolation("{{ {{ x }} }}").ok).toBe(false);
  });
});

describe("analyzeExpression", () => {
  it("插值合法时给出引用", () => {
    const analysis = analyzeExpression("{{ inputs.a }}");
    expect(analysis.interpolationOk).toBe(true);
    expect(analysis.references).toHaveLength(1);
  });

  it("插值不合法时给出问题描述", () => {
    const analysis = analyzeExpression("{{ inputs.a");
    expect(analysis.interpolationOk).toBe(false);
    expect(analysis.interpolationProblem).toBeDefined();
  });
});

describe("checkJsonPathExpression", () => {
  it("$ 开头的表达式通过", () => {
    expect(checkJsonPathExpression("$.a.b").ok).toBe(true);
  });

  it("不以 $ 开头的被拒", () => {
    const result = checkJsonPathExpression("a.b");
    expect(result.ok).toBe(false);
    expect(result.problem).toContain("$");
  });

  it("空表达式被拒", () => {
    expect(checkJsonPathExpression("   ").ok).toBe(false);
  });

  it("定界符不配平被拒", () => {
    expect(checkJsonPathExpression("$.a[0").ok).toBe(false);
  });
});

describe("checkJqExpression", () => {
  it("配平的 jq 程序通过", () => {
    expect(checkJqExpression(".a | select(.b > 1)").ok).toBe(true);
  });

  it("空表达式被拒", () => {
    expect(checkJqExpression("").ok).toBe(false);
  });

  it("括号不配平被拒", () => {
    expect(checkJqExpression(".a | select(.b > 1").ok).toBe(false);
  });

  it("引号不闭合被拒", () => {
    expect(checkJqExpression('.a == "x').ok).toBe(false);
  });
});

"use strict";
/**
 * local/no-select-star
 *
 * 规则：禁止 `SELECT *`。
 *
 * 依据：docs/engineering/engineering-standards.md §3.1；§2.3「RLS 与租户列」。
 * 背景：本平台全表带 `tenant_id` 且开启 RLS，`SELECT *` 会把租户列、
 *       信封密文列、审计列一起拉出，既越权又泄漏。
 */

// 注意：`*` 后面**不能**再加 `\b` —— `*` 与空格都是非单词字符，二者之间不存在单词边界，
// 加了 `\b` 会让规则彻底失效（这是本规则第一版的真实 bug，由 RuleTester 用例抓出）。
const SELECT_STAR = /\bselect\s+(\*|distinct\s+\*)/i;

/**
 * 判断这个字符串字面量是不是"负向断言"的一部分。
 *
 * `expect(sql).not.toContain("SELECT *")` 里的 `SELECT *` 是**被禁止的目标**，
 * 不是**被禁止的行为**——测试正是靠它来断言"生成的 SQL 里没有 SELECT \*"。
 * 这种写法不能被规则拦下，否则唯一的验证手段反而被禁止。
 *
 * 注意只放过 `.not.toContain(...)`：
 *   - `expect(sql).toContain("SELECT *")`（断言**含有**）仍然要报错；
 *   - 真正的 SQL 字面量（`pool.query("SELECT * FROM ...")`）仍然要报错。
 */
function isNegativeContainAssertion(node) {
  const call = node.parent;
  if (!call || call.type !== "CallExpression") return false;
  const callee = call.callee;
  if (callee.type !== "MemberExpression") return false;
  if (callee.property.type !== "Identifier" || callee.property.name !== "toContain") {
    return false;
  }
  const receiver = callee.object;
  if (receiver.type !== "MemberExpression") return false;
  return receiver.property.type === "Identifier" && receiver.property.name === "not";
}

/**
 * 判断这个字符串字面量是不是**测试标题**。
 *
 * `it("UPDATE 带 tenant_id 条件，且不带 SELECT *（ES-54）", …)` 里的 `SELECT *`
 * 是**被讨论的写法**，不是一条 SQL——测试标题常常要**点名**被禁止的写法才能说清断言什么。
 * 拦下它等于逼着测试作者把标题改写成含混的描述，反而降低可读性。
 *
 * 只放过**第一个参数**（标题位置）：`it` / `test` / `describe` / `fit` / `fdescribe` /
 * `xit` / `xtest` 以及它们的 `.each` 变体。断言体里的字符串**不受**此豁免。
 */
const TEST_TITLE_CALLEES = new Set(["it", "test", "describe", "fit", "fdescribe", "xit", "xtest"]);

function isTestTitle(node) {
  const call = node.parent;
  if (!call || call.type !== "CallExpression") return false;
  if (call.arguments.length === 0 || call.arguments[0] !== node) return false;

  const callee = call.callee;
  if (callee.type === "Identifier") {
    return TEST_TITLE_CALLEES.has(callee.name);
  }
  // `it.each([...])("title", …)`：`callee` 是 `it.each(...)` 的调用结果
  if (callee.type === "CallExpression") {
    const inner = callee.callee;
    if (inner.type === "MemberExpression") {
      const owner = inner.object;
      return (
        inner.property.type === "Identifier" &&
        inner.property.name === "each" &&
        owner.type === "Identifier" &&
        TEST_TITLE_CALLEES.has(owner.name)
      );
    }
    return false;
  }
  return false;
}

module.exports = {
  meta: {
    type: "problem",
    docs: {
      description: "禁止 SELECT *，必须显式列出所需列",
      recommended: true,
    },
    schema: [],
    messages: {
      selectStar:
        "禁止 `SELECT *`：必须显式列出所需列（含 `tenant_id`），否则会带出信封密文与审计列。",
    },
  },
  create(context) {
    return {
      Literal(node) {
        if (typeof node.value !== "string") return;
        if (!SELECT_STAR.test(node.value)) return;
        if (isNegativeContainAssertion(node)) return;
        if (isTestTitle(node)) return;
        context.report({ node, messageId: "selectStar" });
      },
    };
  },
};

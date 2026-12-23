"use strict";
/**
 * local/no-local-row-mapper
 *
 * 规则：仓储里**禁止**自己定义行映射函数（`toIso` / `toIsoOrUndefined` / …），
 * 必须用 `@agentvisor/db` 的 `row-mapping` 模块。
 *
 * 依据：docs/engineering/engineering-standards.md §2.4 的 **ES-92**。
 *
 * ## 为什么"自己写一份"会出事
 *
 * `pg` 驱动返回的行值和契约要的形状**不是一回事**：
 *
 * | 列类型        | 驱动返回                       | 契约要的是 |
 * | ------------- | ------------------------------ | ---------- |
 * | `TIMESTAMPTZ` | `Date`                         | ISO 字符串 |
 * | `NUMERIC`     | **`string`**（精度原因）       | `number`   |
 *
 * 于是每个仓储都要写一遍"如果是 Date 就 `toISOString()`"。**每写一遍，
 * 就有一处可能漏掉**——而漏掉的表现不是报错，是 `undefined` 悄悄进了响应体，
 * 或者 `metric_value` 变成字符串 `"12"` 而不是数字 `12`。
 *
 * 更隐蔽的是**两个变体**：`toIso(value)` 与 `toIso(value: … | null)`。
 * 两份副本各自演化，迟早有一份**没跟上**另一份的语义
 * （"缺省"到底该是 `null` 还是 `undefined`）——
 * 而这两种选择在 JSON 序列化后的差别是**键存在**与**键不存在**。
 *
 * ## 生效范围
 *
 * 见 `rules/_scope.js`：路径命中仓储命名、类名以 `Repository` 结尾、
 * 或继承 `TenantRepository`——三者任一命中即生效。
 *
 * `packages/db` 自身**不在**生效范围内——它是行映射函数的**定义处**。
 */

const {
  enclosingClass,
  isDefinitionSite,
  isRepositoryClass,
  isRepositoryPath,
} = require("./_scope");

/** 共享层已经提供的行映射函数——本地**禁止**再定义同名函数。 */
const SHARED_MAPPERS = [
  "toIso",
  "toIsoString",
  "toIsoOrUndefined",
  "toNumberOrNull",
  "toNumberOrUndefined",
  "toStringOrUndefined",
  "toBooleanOrNull",
];

module.exports = {
  meta: {
    type: "problem",
    docs: {
      description: "仓储里禁止自己定义行映射函数，必须用 @agentvisor/db 的 row-mapping",
      recommended: true,
    },
    schema: [],
    messages: {
      localMapper:
        "仓储里禁止自己定义 `{{name}}`（ES-92）：请改用 `@agentvisor/db` 导出的同名函数——" +
        "行映射的「缺省 vs 零」「null vs undefined」语义必须**只有一处**定义，" +
        "否则两份副本迟早会漂移，而漂移的表现是响应体里悄悄多出一个 `null`。",
    },
  },
  create(context) {
    // Windows 上 ESLint 给的是**反斜杠**路径，路径判定必须先归一化成正斜杠。
    const filename = (context.getFilename() || "").replace(/\\/g, "/");
    // 定义处不受约束。
    if (isDefinitionSite(filename)) return {};

    const fileIsRepositoryPath = isRepositoryPath(filename);

    /** 待判定的定义点：{ node, name }。 */
    const candidates = [];
    /** 本文件里是否存在仓储类。 */
    let fileHasRepositoryClass = false;

    function collect(node, name) {
      if (!name || !SHARED_MAPPERS.includes(name)) return;
      candidates.push({ node, name });
    }

    return {
      ClassDeclaration(node) {
        if (isRepositoryClass(node)) fileHasRepositoryClass = true;
      },
      ClassExpression(node) {
        if (isRepositoryClass(node)) fileHasRepositoryClass = true;
      },
      // function toIso(...) { … }
      FunctionDeclaration(node) {
        if (node.id && node.id.type === "Identifier") {
          collect(node, node.id.name);
        }
      },
      // const toIso = (…) => …
      VariableDeclarator(node) {
        if (node.id && node.id.type === "Identifier") {
          const init = node.init;
          const isFunction =
            init && (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression");
          if (isFunction) {
            collect(node, node.id.name);
          }
        }
      },
      // class X { toIso(value) { … } } —— 方法形态同样是"自己写了一份"
      MethodDefinition(node) {
        if (node.kind === "constructor") return;
        if (node.key && node.key.type === "Identifier") {
          collect(node, node.key.name);
        }
      },
      // 判定放到 Program:exit：模块级的定义可能出现在类声明**之前**。
      "Program:exit"() {
        const fileIsRepository = fileIsRepositoryPath || fileHasRepositoryClass;
        if (!fileIsRepository) return;
        for (const { node, name } of candidates) {
          const cls = enclosingClass(node);
          // 类里的定义：只有仓储类才算；模块级的定义：文件是仓储就算。
          if (cls !== null && !isRepositoryClass(cls)) continue;
          context.report({ node, messageId: "localMapper", data: { name } });
        }
      },
    };
  },
};

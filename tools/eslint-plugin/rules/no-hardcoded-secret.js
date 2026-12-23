"use strict";
/**
 * local/no-hardcoded-secret
 *
 * 规则：禁止把密钥类名字面量直接写成字符串常量。
 *
 * 依据：docs/engineering/engineering-standards.md §3.1；§6.2「禁止事项」。
 * 允许的例外：占位符（*** / xxx / <...>）、模板表达式（${...}）、
 *             明显是环境变量名或引用（process.env.X / config.X）、
 *             ID 前缀常量（术语表 §7 的 `xxx_` 形式）。
 */

const SECRET_KEY =
  /^(password|passwd|pwd|secret|token|api_?key|access_?key|private_?key|credential)$/i;
const PLACEHOLDER = /^(\*+|\.+$|<[^>]*>|x+|\{\{.*\}\}|%s|\[.*\])$/i;
/**
 * ID 前缀常量（术语表 §7 的 `xxx_` 形式，如 `cred_` / `agt_`）。
 * 这些是**公开的标识符约定**——写在文档与代码里是设计要求，不可能构成密钥。
 * 不豁免的话，`const ID_PREFIX = { credential: 'cred_' }` 会被误报。
 */
const ID_PREFIX_LITERAL = /^[a-z]{2,5}_$/;

function isSecretishName(name) {
  return typeof name === "string" && SECRET_KEY.test(name);
}

function isAllowedValue(value) {
  if (typeof value !== "string") return true;
  if (value.length === 0) return true;
  if (value.includes("${") || value.includes("{{")) return true;
  if (PLACEHOLDER.test(value.trim())) return true;
  if (ID_PREFIX_LITERAL.test(value.trim())) return true;
  if (value.length < 4) return true;
  return false;
}

module.exports = {
  meta: {
    type: "problem",
    docs: {
      description: "禁止硬编码密钥类字符串字面量",
      recommended: true,
    },
    schema: [],
    messages: {
      hardcoded:
        "疑似硬编码密钥字面量（变量名「{{name}}」）。密钥必须走 `@agentvisor/config` + KMS 信封加密，禁止出现在代码里。",
    },
  },
  create(context) {
    function report(node, name) {
      context.report({ node, messageId: "hardcoded", data: { name } });
    }

    return {
      VariableDeclarator(node) {
        if (node.id.type !== "Identifier") return;
        if (!isSecretishName(node.id.name)) return;
        if (node.init && node.init.type === "Literal" && typeof node.init.value === "string") {
          if (!isAllowedValue(node.init.value)) report(node.init, node.id.name);
        }
      },
      Property(node) {
        if (node.computed) return;
        const key = node.key;
        const name =
          key.type === "Identifier"
            ? key.name
            : key.type === "Literal" && typeof key.value === "string"
              ? key.value
              : null;
        if (!isSecretishName(name)) return;
        if (
          node.value &&
          node.value.type === "Literal" &&
          typeof node.value.value === "string" &&
          !isAllowedValue(node.value.value)
        ) {
          report(node.value, name);
        }
      },
    };
  },
};

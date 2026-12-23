"use strict";
/**
 * AgentVisor 仓库私有 ESLint 规则集。
 *
 * 对应 docs/engineering/engineering-standards.md §3.1 表格中的三条 `local/*` 规则：
 *   - local/no-missing-request-context  仓储方法首参必须是 ctx: RequestContext
 *   - local/no-hardcoded-secret         禁止硬编码密钥字面量
 *   - local/no-select-star              禁止 SELECT *
 *
 * 规则实现为纯 CommonJS，不依赖 TypeScript 编译器，可被 ESLint 直接加载。
 */

const noMissingRequestContext = require("./rules/no-missing-request-context");
const noHardcodedSecret = require("./rules/no-hardcoded-secret");
const noSelectStar = require("./rules/no-select-star");

module.exports = {
  meta: { name: "eslint-plugin-agentvisor", version: "0.1.0" },
  rules: {
    "no-missing-request-context": noMissingRequestContext,
    "no-hardcoded-secret": noHardcodedSecret,
    "no-select-star": noSelectStar,
  },
};

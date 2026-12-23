"use strict";
/**
 * AgentVisor —— ESLint 主配置。
 *
 * 规则清单与工程规范 §3.1 一一对应（规范是唯一真源，本文件是它的可执行落地）。
 * `local/*` 五条规则由仓库私有插件 eslint-plugin-agentvisor 提供
 * （实现见 tools/eslint-plugin/）。
 */

module.exports = {
  root: true,
  env: {
    node: true,
    es2022: true,
  },
  parser: "@typescript-eslint/parser",
  parserOptions: {
    project: [
      "./tsconfig.json",
      "./tools/tsconfig.json",
      "./tools/eslint-plugin/tsconfig.json",
      "./apps/console/tsconfig.json",
    ],
    tsconfigRootDir: __dirname,
    sourceType: "module",
    ecmaVersion: 2022,
  },
  plugins: ["@typescript-eslint", "import", "agentvisor"],
  extends: [
    "eslint:recommended",
    "plugin:@typescript-eslint/recommended",
    "plugin:@typescript-eslint/recommended-type-checked",
    "plugin:import/recommended",
    "plugin:import/typescript",
    "prettier",
  ],
  settings: {
    "import/resolver": {
      node: { extensions: [".js", ".ts", ".json"] },
      typescript: { alwaysTryTypes: true },
    },
    "import/parsers": {
      "@typescript-eslint/parser": [".ts", ".tsx"],
    },
  },
  rules: {
    "@typescript-eslint/no-explicit-any": "error",
    "@typescript-eslint/no-floating-promises": "error",
    "@typescript-eslint/explicit-module-boundary-types": "error",
    "@typescript-eslint/consistent-type-imports": "error",
    "@typescript-eslint/no-unused-vars": [
      "error",
      { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
    ],
    "import/no-cycle": "error",
    "import/no-unresolved": "off",

    "no-restricted-imports": [
      "error",
      {
        patterns: [
          {
            group: ["**/apps/*"],
            message: "apps 之间禁止互相依赖（ES-04），需要复用就下沉到 packages/。",
          },
        ],
      },
    ],

    "no-restricted-syntax": [
      "error",
      {
        selector: "Literal[value=/^(100|200|300|400|500)[0-9]{2}$/]",
        message: "禁止硬编码错误码，请使用 @agentvisor/protocol 导出的常量（ES-50）。",
      },
      {
        selector: "CallExpression[callee.name='console']",
        message: "禁止 console.*，统一使用 @agentvisor/logger。",
      },
      {
        selector: "MemberExpression[object.name='process'][property.name='env']",
        message: "禁止直读 process.env，必须经 @agentvisor/config（ES-51）。",
      },
      {
        selector: "DebuggerStatement",
        message: "禁止提交 debugger 语句。",
      },
    ],

    "agentvisor/no-missing-request-context": "error",
    "agentvisor/no-hardcoded-secret": "error",
    "agentvisor/no-select-star": "error",
    "agentvisor/no-direct-tenant-transaction": "error",
    "agentvisor/no-local-row-mapper": "error",
  },
  overrides: [
    {
      // ES-13：sdk-* 只依赖 protocol，禁止依赖数据层、租户层与 adapter-sdk
      files: [
        "packages/sdk-typescript/**/*.ts",
        "packages/sdk-python/**/*",
        "packages/sdk-java/**/*",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["@agentvisor/db", "@agentvisor/tenancy", "@agentvisor/adapter-sdk"],
                message: "sdk-* 禁止依赖数据层、租户层与 adapter-sdk（ES-13）。",
              },
            ],
          },
        ],
      },
    },
    {
      // ES-13：adapter-sdk 只依赖 protocol，禁止依赖数据层与租户层
      files: ["packages/adapter-sdk/**/*.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["@agentvisor/db", "@agentvisor/tenancy"],
                message: "adapter-sdk 禁止依赖数据层与租户层（ES-13）。",
              },
            ],
          },
        ],
      },
    },
    {
      // 配置包是环境变量的**唯一**合法读取点（ES-51 的例外，也是它的职责所在）
      files: ["packages/config/**/*.ts"],
      rules: {
        "no-restricted-syntax": [
          "error",
          {
            selector: "CallExpression[callee.name='console']",
            message: "禁止 console.*，统一使用 @agentvisor/logger。",
          },
          {
            selector: "DebuggerStatement",
            message: "禁止提交 debugger 语句。",
          },
        ],
      },
    },
    {
      // 示例智能体不是平台进程，允许直读 PORT 等编排注入的变量
      files: ["apps/agent-demo/**/*.ts"],
      rules: {
        "no-restricted-syntax": [
          "error",
          {
            selector: "Literal[value=/^(100|200|300|400|500)[0-9]{2}$/]",
            message: "禁止硬编码错误码，请使用 @agentvisor/protocol 导出的常量（ES-50）。",
          },
          {
            selector: "CallExpression[callee.name='console']",
            message: "禁止 console.*，统一使用 @agentvisor/logger。",
          },
          {
            selector: "DebuggerStatement",
            message: "禁止提交 debugger 语句。",
          },
        ],
      },
    },
    {
      // ES-10：domain 层必须是纯 TypeScript —— 禁 NestJS 装饰器 / ORM / HTTP 客户端 / DB 驱动
      files: ["**/domain/**/*.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["@nestjs/*", "typeorm", "axios", "node-fetch", "pg", "undici"],
                message:
                  "domain 层必须是纯 TypeScript（ES-10）：禁止 NestJS / ORM / HTTP 客户端 / 数据库驱动。",
              },
            ],
          },
        ],
      },
    },
    {
      // 测试文件（**含 `.tsx`**——前端的组件用例是 `.tsx`）。
      //
      // 为什么前端测试也要进这条 override：`.tsx` 用例里会出现
      // 「构造一个假的 fetch 实现」这类代码——它天然没有 `await`，
      // 也会为了断言而做必要的类型断言。把这些规则放开，
      // 是为了让**产品代码**保持严格，而不是为了让测试写得好看。
      files: [
        "**/test/**/*.ts",
        "**/test/**/*.tsx",
        "**/*.spec.ts",
        "**/*.spec.tsx",
        "**/*.test.ts",
        "**/*.test.tsx",
      ],
      rules: {
        "@typescript-eslint/no-explicit-any": "off",
        "@typescript-eslint/explicit-module-boundary-types": "off",
        "agentvisor/no-hardcoded-secret": "off",
        // 数据访问层的两条规则（ES-89 / ES-92）在测试里**不适用**：
        //   ① `no-direct-tenant-transaction`：`test/live/*.live-check.ts` 的**全部目的**
        //      就是用应用角色（`NOSUPERUSER NOBYPASSRLS`）直接连库，
        //      好验证 RLS 是不是真的在过滤——绕开基类正是它要干的事。
        //   ② `no-local-row-mapper`：测试里的行映射是**夹具**（假数据），
        //      不进生产响应体，语义漂移不构成风险。
        "agentvisor/no-direct-tenant-transaction": "off",
        "agentvisor/no-local-row-mapper": "off",
        "@typescript-eslint/require-await": "off",
        "@typescript-eslint/no-unsafe-assignment": "off",
        "@typescript-eslint/no-unsafe-member-access": "off",
        "@typescript-eslint/no-unsafe-argument": "off",
        "@typescript-eslint/no-unsafe-call": "off",
        "@typescript-eslint/no-unsafe-return": "off",
        // ES-51 的例外（ES-44）：测试必须能**操纵**环境变量才能验证配置解析，
        // 因此这里只放开 `process.env`，其余限制（错误码字面量 / console / debugger）照旧。
        "no-restricted-syntax": [
          "error",
          {
            selector: "Literal[value=/^(100|200|300|400|500)[0-9]{2}$/]",
            message: "禁止硬编码错误码，请使用 @agentvisor/protocol 导出的常量（ES-50）。",
          },
          {
            selector: "CallExpression[callee.name='console']",
            message: "禁止 console.*，统一使用 @agentvisor/logger。",
          },
          {
            selector: "DebuggerStatement",
            message: "禁止提交 debugger 语句。",
          },
        ],
      },
    },
    {
      files: ["tools/**/*.ts"],
      rules: {
        "@typescript-eslint/no-explicit-any": "off",
        "@typescript-eslint/explicit-module-boundary-types": "off",
        "no-restricted-syntax": "off",
      },
    },
    {
      // 前端 SPA：浏览器环境 + 与后端不同的日志出口。
      //
      // ① `import/no-cycle`：前端组件之间互相引用是常态（页面 → 组件 → 组件），
      //    循环依赖在打包器里不成问题。
      // ② `console.*`：后端的规矩是"禁止 console.*，统一用 @agentvisor/logger"——
      //    那是 **Node 侧**的规矩（logger 写 stdout）。浏览器里没有 stdout，
      //    也没有进程；控制台的"日志出口"就是浏览器控制台本身。
      //    所以这里放行 `console.error` / `console.warn`（异常与告警），
      //    **仍然禁止** `console.log` / `console.debug`（调试噪音）。
      // ③ 错误码字面量禁令（ES-50）**保留**：控制台的错误码必须来自
      //    `@agentvisor/protocol` 的生成产物，不许手写数字。
      files: ["apps/console/**/*.{ts,tsx}"],
      env: {
        browser: true,
      },
      rules: {
        "import/no-cycle": "off",
        "no-restricted-syntax": [
          "error",
          {
            selector: "Literal[value=/^(100|200|300|400|500)[0-9]{2}$/]",
            message: "禁止硬编码错误码，请使用 @agentvisor/protocol 导出的常量（ES-50）。",
          },
          {
            selector: "CallExpression[callee.object.name='console'][callee.property.name='log']",
            message:
              "禁止 console.log（前端调试噪音），需要输出请用 console.error / console.warn。",
          },
          {
            selector: "CallExpression[callee.object.name='console'][callee.property.name='debug']",
            message: "禁止 console.debug。",
          },
          {
            selector: "MemberExpression[object.name='process'][property.name='env']",
            message: "禁止直读 process.env，前端请用 import.meta.env（ES-51）。",
          },
          {
            selector: "DebuggerStatement",
            message: "禁止提交 debugger 语句。",
          },
        ],
      },
    },
    {
      // k6 压测脚本：**不是平台进程**——它跑在 k6 的 JS 运行时里，不在 Node 里。
      //   ① `console.log` 是 k6 的 stdout（不是平台日志），必须放行；
      //   ② `__ENV` 才是 k6 的环境变量来源，`process.env` 在 k6 里不存在；
      //   ③ 它不在任何 tsconfig 里，因此**没有类型信息**——
      //      所有需要类型信息的规则对它一律关闭（否则 ESLint 直接报
      //      "parserOptions.project has been provided for @typescript-eslint/parser"）。
      files: ["capacity/**/*.js"],
      // k6 的运行时全局：环境变量与 VU 上下文标识。
      globals: {
        __ENV: "readonly",
        __VU: "readonly",
        __ITER: "readonly",
        __ITERATIONS: "readonly",
        __DURATION: "readonly",
        __SCENARIO: "readonly",
      },
      parserOptions: {
        project: null,
        ecmaVersion: 2022,
        sourceType: "module",
      },
      rules: {
        "@typescript-eslint/await-thenable": "off",
        "@typescript-eslint/consistent-return": "off",
        "@typescript-eslint/consistent-type-exports": "off",
        "@typescript-eslint/dot-notation": "off",
        "@typescript-eslint/naming-convention": "off",
        "@typescript-eslint/no-array-delete": "off",
        "@typescript-eslint/no-base-to-string": "off",
        "@typescript-eslint/no-confusing-void-expression": "off",
        "@typescript-eslint/no-deprecated": "off",
        "@typescript-eslint/no-duplicate-type-constituents": "off",
        "@typescript-eslint/no-floating-promises": "off",
        "@typescript-eslint/no-for-in-array": "off",
        "@typescript-eslint/no-generated-empty-object-type": "off",
        "@typescript-eslint/no-implied-eval": "off",
        "@typescript-eslint/no-meaningless-void-operator": "off",
        "@typescript-eslint/no-misused-promises": "off",
        "@typescript-eslint/no-misused-spread": "off",
        "@typescript-eslint/no-mixed-enums": "off",
        "@typescript-eslint/no-redundant-type-constituents": "off",
        "@typescript-eslint/no-unnecessary-boolean-literal-compare": "off",
        "@typescript-eslint/no-unnecessary-condition": "off",
        "@typescript-eslint/no-unnecessary-qualifier": "off",
        "@typescript-eslint/no-unnecessary-template-expression": "off",
        "@typescript-eslint/no-unnecessary-type-arguments": "off",
        "@typescript-eslint/no-unnecessary-type-assertion": "off",
        "@typescript-eslint/no-unnecessary-type-conversion": "off",
        "@typescript-eslint/no-unnecessary-type-parameters": "off",
        "@typescript-eslint/no-unsafe-argument": "off",
        "@typescript-eslint/no-unsafe-assignment": "off",
        "@typescript-eslint/no-unsafe-call": "off",
        "@typescript-eslint/no-unsafe-class-instance-assignment": "off",
        "@typescript-eslint/no-unsafe-enum-assignment": "off",
        "@typescript-eslint/no-unsafe-enum-comparison": "off",
        "@typescript-eslint/no-unsafe-member-access": "off",
        "@typescript-eslint/no-unsafe-return": "off",
        "@typescript-eslint/no-unsafe-type-assertion": "off",
        "@typescript-eslint/no-unsafe-unary-minus": "off",
        "@typescript-eslint/no-useless-default-assignment": "off",
        "@typescript-eslint/non-nullable-type-assertion-style": "off",
        "@typescript-eslint/only-throw-error": "off",
        "@typescript-eslint/prefer-destructuring": "off",
        "@typescript-eslint/prefer-find": "off",
        "@typescript-eslint/prefer-includes": "off",
        "@typescript-eslint/prefer-nullish-coalescing": "off",
        "@typescript-eslint/prefer-optional-chain": "off",
        "@typescript-eslint/prefer-promise-reject-errors": "off",
        "@typescript-eslint/prefer-readonly": "off",
        "@typescript-eslint/prefer-readonly-parameter-types": "off",
        "@typescript-eslint/prefer-reduce-type-parameter": "off",
        "@typescript-eslint/prefer-regexp-exec": "off",
        "@typescript-eslint/prefer-return-this-type": "off",
        "@typescript-eslint/prefer-string-starts-ends-with": "off",
        "@typescript-eslint/promise-function-async": "off",
        "@typescript-eslint/related-getter-setter-pairs": "off",
        "@typescript-eslint/require-array-sort-compare": "off",
        "@typescript-eslint/require-await": "off",
        "@typescript-eslint/restrict-plus-operands": "off",
        "@typescript-eslint/restrict-template-expressions": "off",
        "@typescript-eslint/return-await": "off",
        "@typescript-eslint/strict-boolean-expressions": "off",
        "@typescript-eslint/strict-void-return": "off",
        "@typescript-eslint/switch-exhaustiveness-check": "off",
        "@typescript-eslint/unbound-method": "off",
        "@typescript-eslint/use-unknown-in-catch-callback-variable": "off",
        "@typescript-eslint/explicit-module-boundary-types": "off",
        "@typescript-eslint/consistent-type-imports": "off",
        "no-restricted-syntax": [
          "error",
          {
            selector: "DebuggerStatement",
            message: "禁止提交 debugger 语句。",
          },
        ],
      },
    },
  ],
  ignorePatterns: [
    "node_modules/",
    "**/dist/",
    "**/coverage/",
    "**/.turbo/",
    "packages/protocol/src/generated/",
    "packages/sdk-python/visor_sdk/generated/",
    "packages/sdk-java/src/main/java/",
    "docs/_archive/",
    // 仓库私有的 ESLint 插件是**纯 CommonJS 运行时代码**（ESLint 直接 require 它，
    // 不能是 TS 源码），其质量由 jest 的 RuleTester 用例保证，见
    // tools/eslint-plugin/test/。
    "tools/eslint-plugin/",
  ],
};

import type { Config } from "jest";

/**
 * Jest 配置（工程规范 §5）。
 *
 * 覆盖率门槛在这里**硬编码**，CI 不可绕过（ES-42）：
 *   全局            lines ≥ 80 / branches ≥ 75 / functions ≥ 70 / statements ≥ 80
 *   packages/protocol        ≥ 95 / 90 / 90 / 95
 *   packages/orchestration   ≥ 90 / 85 / 90 / 90
 *   packages/adapter-sdk     ≥ 90 / 85 / 85 / 90
 *   packages/db              ≥ 85 / 80 / 80 / 85
 *   packages/tenancy         ≥ 85 / 80 / 80 / 85
 *   apps/adapter-runtime     ≥ 80 / 75 / 70 / 80
 *
 * 规则 ES-40：`packages/protocol/src/generated/` 不计入覆盖率（代码生成物）。
 */

const config: Config = {
  rootDir: ".",
  testEnvironment: "node",
  roots: ["<rootDir>/packages", "<rootDir>/apps", "<rootDir>/tools"],
  testMatch: ["**/test/**/*.test.ts", "**/test/**/*.test.js"],
  testPathIgnorePatterns: ["/node_modules/", "/dist/", "/apps/console/"],
  moduleFileExtensions: ["ts", "js", "json"],
  moduleNameMapper: {
    "^@agentvisor/protocol$": "<rootDir>/packages/protocol/src/index.ts",
    "^@agentvisor/orchestration$": "<rootDir>/packages/orchestration/src/index.ts",
    "^@agentvisor/agent-runtime$": "<rootDir>/packages/agent-runtime/src/index.ts",
    "^@agentvisor/agent-runtime/domain$": "<rootDir>/packages/agent-runtime/src/domain/index.ts",
    "^@agentvisor/agent-runtime/application$":
      "<rootDir>/packages/agent-runtime/src/application/index.ts",
    "^@agentvisor/agent-runtime/infrastructure$":
      "<rootDir>/packages/agent-runtime/src/infrastructure/index.ts",
    "^@agentvisor/agent-runtime/testing$": "<rootDir>/packages/agent-runtime/test/support/fakes.ts",
    "^@agentvisor/task-runtime$": "<rootDir>/packages/task-runtime/src/index.ts",
    "^@agentvisor/task-runtime/domain$": "<rootDir>/packages/task-runtime/src/domain/index.ts",
    "^@agentvisor/task-runtime/application$":
      "<rootDir>/packages/task-runtime/src/application/index.ts",
    "^@agentvisor/task-runtime/infrastructure$":
      "<rootDir>/packages/task-runtime/src/infrastructure/index.ts",
    "^@agentvisor/task-runtime/testing$": "<rootDir>/packages/task-runtime/test/support/fakes.ts",
    "^@agentvisor/config$": "<rootDir>/packages/config/src/index.ts",
    "^@agentvisor/logger$": "<rootDir>/packages/logger/src/index.ts",
    "^@agentvisor/telemetry$": "<rootDir>/packages/telemetry/src/index.ts",
    "^@agentvisor/db$": "<rootDir>/packages/db/src/index.ts",
    "^@agentvisor/health$": "<rootDir>/packages/health/src/index.ts",
    "^@agentvisor/health/domain$": "<rootDir>/packages/health/src/domain/index.ts",
    "^@agentvisor/health/application$": "<rootDir>/packages/health/src/application/index.ts",
    "^@agentvisor/health/infrastructure$": "<rootDir>/packages/health/src/infrastructure/index.ts",
    "^@agentvisor/health/testing$": "<rootDir>/packages/health/test/support/fakes.ts",
    "^@agentvisor/metrics$": "<rootDir>/packages/metrics/src/index.ts",
    "^@agentvisor/alert$": "<rootDir>/packages/alert/src/index.ts",
    "^@agentvisor/alert/domain$": "<rootDir>/packages/alert/src/domain/index.ts",
    "^@agentvisor/alert/application$": "<rootDir>/packages/alert/src/application/index.ts",
    "^@agentvisor/alert/infrastructure$": "<rootDir>/packages/alert/src/infrastructure/index.ts",
    "^@agentvisor/retention$": "<rootDir>/packages/retention/src/index.ts",
    "^@agentvisor/retention/domain$": "<rootDir>/packages/retention/src/domain/index.ts",
    "^@agentvisor/retention/application$": "<rootDir>/packages/retention/src/application/index.ts",
    "^@agentvisor/retention/infrastructure$":
      "<rootDir>/packages/retention/src/infrastructure/index.ts",
    "^@agentvisor/tenancy$": "<rootDir>/packages/tenancy/src/index.ts",
    "^@agentvisor/adapter-sdk$": "<rootDir>/packages/adapter-sdk/src/index.ts",
    "^@agentvisor/adapter-sdk/domain$": "<rootDir>/packages/adapter-sdk/src/domain/index.ts",
    "^@agentvisor/adapter-sdk/application$":
      "<rootDir>/packages/adapter-sdk/src/application/index.ts",
    "^@agentvisor/adapter-sdk/infrastructure$":
      "<rootDir>/packages/adapter-sdk/src/infrastructure/index.ts",
    "^@agentvisor/test-utils$": "<rootDir>/packages/test-utils/src/index.ts",
    "^@agentvisor/test-utils/testing$": "<rootDir>/packages/test-utils/src/testing/index.ts",
    "^@agentvisor/sdk-typescript$": "<rootDir>/packages/sdk-typescript/src/index.ts",
  },
  transform: {
    // `isolatedModules` 写在 tsconfig.base.json 里（TS 侧开关）；
    // ts-jest 自身的同名选项已废弃，不要重复设置。
    "^.+\\.ts$": ["ts-jest", { tsconfig: "<rootDir>/tsconfig.json" }],
  },
  collectCoverageFrom: [
    "packages/*/src/**/*.ts",
    "apps/*/src/**/*.ts",
    "!packages/protocol/src/generated/**",
    // ES-43：进程入口与前端不计入 Node 侧覆盖率
    "!apps/*/src/main.ts",
    "!apps/console/**",
    "!**/*.d.ts",
  ],
  coverageReporters: ["text", "lcov", "json-summary"],
  coverageThreshold: {
    global: { lines: 80, branches: 75, functions: 70, statements: 80 },
    "./packages/protocol/": { lines: 95, branches: 90, functions: 90, statements: 95 },
    "./packages/orchestration/": { lines: 90, branches: 85, functions: 90, statements: 90 },
    "./packages/adapter-sdk/": { lines: 90, branches: 85, functions: 85, statements: 90 },
    "./packages/sdk-typescript/": { lines: 70, branches: 60, functions: 60, statements: 70 },
    "./packages/db/": { lines: 85, branches: 80, functions: 80, statements: 85 },
    "./packages/tenancy/": { lines: 85, branches: 80, functions: 80, statements: 85 },
    "./apps/adapter-runtime/": { lines: 80, branches: 75, functions: 70, statements: 80 },
    "./apps/": { lines: 80, branches: 75, functions: 70, statements: 80 },
  },
};

export default config;

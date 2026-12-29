import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/**
 * 控制台的**前端测试**配置。
 *
 * ## 为什么用 Vitest 而不是 Jest
 *
 * 仓库的 Jest 门禁是 **Node 侧**的：`testEnvironment: "node"`、只转译 `.ts`、
 * 且按 ES-43 把 `apps/console/**` 排除在覆盖率之外。要在 Node 侧跑 React 组件，
 * 得把 jsdom 环境、`.tsx` 转译、CSS 模块 mock **三套配置**塞进同一个 Jest——
 * 那是在用 Jest 模拟 Vite。
 *
 * Vitest 直接复用 `vite.config.ts` 的插件与解析规则（同一份配置、同一套转译），
 * 自带 jsdom 环境与 `@testing-library/react` 生态，是这套栈的原生选择。
 * 代价是仓库有**两个**测试运行器——因此下面这条门禁是**独立**的，
 * 且必须同时进 `run_all_gates.sh` 与 CI（规则 CI-27：本地与 CI 同源）。
 *
 * ## 覆盖率的取舍
 *
 * 控制台的覆盖率**不进** Node 侧的全局门槛（ES-43 已把 `apps/console/**`
 * 排除在 `jest.config.ts` 的 `collectCoverageFrom` 之外）。前端有自己的
 * 覆盖率报告（`pnpm --filter @agentvisor/console test:coverage`），
 * 但**不设硬门槛**——前端组件测试的价值在于行为断言，不在于行覆盖率。
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@agentvisor/protocol": resolve(__dirname, "../../packages/protocol/src/index.ts"),
      // 与 `vite.config.ts` 保持同源：测试里跑的必须和浏览器里跑的是同一份源码。
      "@agentvisor/alert/domain": resolve(__dirname, "../../packages/alert/src/domain/index.ts"),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./test/setup.ts"],
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    restoreMocks: true,
    // 超时放宽到 15s：默认 5s 在**机器有负载**时会误杀用例
    // （实测同一文件在空载下 0.9s、在门禁全量跑时 >5s，触发 "Test timed out"）。
    // 超时**不是断言**——放宽它不会让一个真正失败的用例变绿，只会去掉
    // "CI 机器慢 = 随机红" 这种假阳性。断言本身仍然是硬判据。
    testTimeout: 15000,
    hookTimeout: 15000,
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: ["src/**/*.{ts,tsx}"],
    },
  },
});

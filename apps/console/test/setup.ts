/**
 * 前端测试的全局装配。
 *
 * 两件事：
 *   ① 引入 `@testing-library/jest-dom/vitest`——它把 `toBeInTheDocument` 之类的
 *      断言注册进 Vitest 的 `expect`（不是 Jest 的），并带上类型声明；
 *   ② jsdom **没有实现** `matchMedia` 与 `ResizeObserver`，而
 *      `@testing-library/react` 与图表容器都会去调它们——不补就会在
 *      "渲染成功"之前就抛 `TypeError: matchMedia is not a function`，
 *      报错信息还会指向错误的地方，浪费排查时间。
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";

import { cleanup, configure } from "@testing-library/react";

/**
 * 异步工具（`findBy*` / `waitFor`）的等待上限。
 *
 * 默认值是 **1000ms**——在 jsdom + 冷启动（首个用例要现编译 React 与图表栈）
 * 下不够用：查询本身没问题，只是**还没渲染完**。那会让用例间歇性地红，
 * 而失败原因与被测行为无关。
 *
 * 5000ms 是"足够慢也足够快"的上限：真失败时仍然会红，只是慢 4 秒。
 */
configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  cleanup();
});

if (typeof window !== "undefined") {
  if (typeof window.matchMedia !== "function") {
    window.matchMedia = (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: (): void => undefined,
      removeListener: (): void => undefined,
      addEventListener: (): void => undefined,
      removeEventListener: (): void => undefined,
      dispatchEvent: (): boolean => false,
    });
  }

  if (typeof window.ResizeObserver !== "function") {
    window.ResizeObserver = class {
      public observe(): void {
        /* 空实现：jsdom 不做布局观察 */
      }
      public unobserve(): void {
        /* 空实现 */
      }
      public disconnect(): void {
        /* 空实现 */
      }
    };
  }
}

/**
 * `window.fetch` 的默认桩。
 *
 * 每个用例自己 `vi.stubGlobal("fetch", ...)` 覆盖；这里的默认桩让"忘了 stub"
 * 的用例**失败**而不是静默走网络。
 */
if (typeof globalThis.fetch !== "function") {
  vi.stubGlobal("fetch", (): never => {
    throw new Error("测试未桩掉 fetch");
  });
}

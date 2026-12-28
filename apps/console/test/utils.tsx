/**
 * 测试装配：把页面放进真实的 provider 栈里渲染。
 *
 * 原则：**不 mock 自己的代码**——只替换最外层的 `fetch`。
 * 包络解包、错误分类、查询缓存、渲染逻辑都跑真实实现，
 * 这样测试才有"行为断言"的价值（而不是"断言 mock 被调用了"）。
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, type RenderResult } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { vi } from "vitest";

import { ApiProvider } from "../src/api/ApiContext";
import { ApiClient } from "../src/api/client";
import { I18nProvider } from "../src/i18n/I18nContext";

export const TEST_PROJECT_ID = "prj_test";

export interface RenderWithProvidersOptions {
  /** 路由模板，必须含 `:projectId` 之类的参数。 */
  routePattern: string;
  /** 实际访问的地址。 */
  route: string;
  /** 令牌（默认给一个假的，避免每个用例都写）。 */
  accessToken?: string | null;
  /**
   * 在**渲染之前**装好的 fetch 实现。
   *
   * React Query 在挂载时就会发第一个请求，所以 mock 必须在 render 之前就位——
   * 否则第一次请求会拿到 `undefined`，测出来的行为是"未处理异常"而不是产品行为。
   */
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  /**
   * 额外注册的路由元素。
   *
   * 断言"页面跳走了"时需要**目标页**也有路由，否则 `MemoryRouter` 匹配不到
   * 任何路由，页面直接消失——那样的断言分不清"跳对了"与"跳到不存在的地址"。
   * 传一个包含若干 `<Route>` 的片段即可。
   */
  extraRoutes?: ReactElement;
}

export interface RenderWithProvidersResult extends RenderResult {
  fetchMock: ReturnType<typeof vi.fn>;
  queryClient: QueryClient;
}

export function renderWithProviders(
  ui: ReactElement,
  options: RenderWithProvidersOptions,
): RenderWithProvidersResult {
  const fetchMock = vi.fn(options.fetchImpl ?? (async () => jsonResponse(okEnvelope(null))));
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  const client = new ApiClient({
    getAccessToken: () => options.accessToken ?? "test-token",
    fetchImpl: fetchMock,
  });

  const result = render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider initialLocale="zh-CN">
        <ApiProvider client={client}>
          <MemoryRouter initialEntries={[options.route]}>
            <Routes>
              <Route path={options.routePattern} element={ui} />
              {options.extraRoutes}
            </Routes>
          </MemoryRouter>
        </ApiProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );

  return { ...result, fetchMock, queryClient };
}

/** 构造一个成功的包络响应。 */
export function okEnvelope(data: unknown): Record<string, unknown> {
  return {
    code: 0,
    message: "success",
    data,
    trace_id: "tr_test",
    request_id: "req_test",
    timestamp: "2026-12-12T07:30:00.123Z",
  };
}

/** 构造一个失败的包络响应。 */
export function failEnvelope(
  code: number,
  message: string,
  details?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    code,
    message,
    data: null,
    trace_id: "tr_failed",
    request_id: "req_failed",
    timestamp: "2026-12-12T07:30:00.123Z",
    ...(details === undefined ? {} : { details }),
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * 构造一个 SSE 响应。
 *
 * `keepOpen` 为真时**不关闭**流——真实的事件流是长连接，
 * 要模拟"SSE 可用"就必须让连接保持打开；否则控制台会认为通道已断，
 * 从而降级为轮询（CV-23）。
 */
export function sseResponse(
  frames: readonly string[],
  options: { keepOpen?: boolean } = {},
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      if (options.keepOpen !== true) {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

/**
 * 把 `fetch` 的第一个参数还原成 URL 字符串。
 *
 * `RequestInfo | URL` 有三种形态：`string` / `URL` / `Request`。
 * 直接 `String(input)` 对 `Request` 会得到 `"[object Request]"`——
 * 路由匹配会全部落空，失败原因还很难看懂，所以这里显式分派。
 */
export function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

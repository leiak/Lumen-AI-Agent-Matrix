/**
 * API 客户端的断言。
 *
 * 关注四件事：
 *   ① 认证：只发 `Authorization: Bearer`（平台不读 Cookie，U-13）；
 *   ② 失败判定：HTTP 非 2xx **或** `code !== 0`；
 *   ③ 认证失效回调（`40002` / `40006`）——会话是全局事件；
 *   ④ 查询参数：`undefined` 的键不拼进 query string（未知参数会让后端 10001）。
 */
import { describe, expect, it, vi } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { ApiClient } from "../../src/api/client";
import { ApiError } from "../../src/api/envelope";

function okEnvelope(data: unknown): Record<string, unknown> {
  return {
    code: 0,
    message: "success",
    data,
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    request_id: "req_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    timestamp: "2026-12-12T07:30:00.123Z",
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("ApiClient", () => {
  it("带上 Bearer 头并解包 data", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(okEnvelope({ id: "agt_1" })));
    const client = new ApiClient({
      getAccessToken: () => "token-abc",
      fetchImpl: fetchImpl,
    });

    const result = await client.request<{ id: string }>("/v1/projects/prj_1/agents");

    expect(result).toEqual({ id: "agt_1" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/v1/projects/prj_1/agents");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer token-abc");
  });

  it("没有令牌时不发 Authorization 头", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(okEnvelope({})));
    const client = new ApiClient({
      getAccessToken: () => null,
      fetchImpl: fetchImpl,
    });

    await client.request("/v1/projects/prj_1/agents");

    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["Authorization"]).toBeUndefined();
  });

  it("code !== 0 时抛 ApiError（即使 HTTP 是 200）", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        ...okEnvelope(null),
        code: ERROR_CODES.AGENT_NOT_FOUND,
        message: "agent not found",
        data: null,
      }),
    );
    const client = new ApiClient({
      getAccessToken: () => "token",
      fetchImpl: fetchImpl,
    });

    await expect(client.request("/v1/projects/prj_1/agents/agt_1")).rejects.toBeInstanceOf(
      ApiError,
    );
  });

  it("HTTP 非 2xx 时抛 ApiError 并保留 trace_id", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        {
          ...okEnvelope(null),
          code: ERROR_CODES.ROLE_FORBIDDEN,
          message: "role forbidden",
          data: null,
        },
        403,
      ),
    );
    const client = new ApiClient({
      getAccessToken: () => "token",
      fetchImpl: fetchImpl,
    });

    try {
      await client.request("/v1/projects/prj_1/agents");
      expect.unreachable("应当抛出 ApiError");
    } catch (error) {
      const apiError = error as ApiError;
      expect(apiError.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(apiError.httpStatus).toBe(403);
      expect(apiError.traceId).toBe("tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
    }
  });

  it("认证失效时调用 onUnauthorized", async () => {
    const onUnauthorized = vi.fn();
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        {
          ...okEnvelope(null),
          code: ERROR_CODES.TOKEN_EXPIRED,
          message: "token expired",
          data: null,
        },
        401,
      ),
    );
    const client = new ApiClient({
      getAccessToken: () => "token",
      fetchImpl: fetchImpl,
      onUnauthorized,
    });

    await expect(client.request("/v1/projects/prj_1/agents")).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("undefined 的查询参数不拼进 query string（后端对未知参数返回 10001）", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(okEnvelope({ items: [] })));
    const client = new ApiClient({
      getAccessToken: () => "token",
      fetchImpl: fetchImpl,
    });

    await client.request("/v1/projects/prj_1/agents", {
      query: { page: 1, keyword: undefined, tag: "ops" },
    });

    const [url] = fetchImpl.mock.calls[0] as unknown as [string];
    expect(url).toBe("/v1/projects/prj_1/agents?page=1&tag=ops");
  });

  it("网络中断归类为 network 错误", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const client = new ApiClient({
      getAccessToken: () => "token",
      fetchImpl: fetchImpl,
    });

    try {
      await client.request("/v1/projects/prj_1/agents");
      expect.unreachable("应当抛出 ApiError");
    } catch (error) {
      const apiError = error as ApiError;
      expect(apiError.kind).toBe("network");
      expect(apiError.traceId).not.toBe("");
    }
  });

  it("响应体不是包络时归类为序列化错误", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response("<html>502</html>", { status: 502, headers: { "Content-Type": "text/html" } }),
    );
    const client = new ApiClient({
      getAccessToken: () => "token",
      fetchImpl: fetchImpl,
    });

    try {
      await client.request("/v1/projects/prj_1/agents");
      expect.unreachable("应当抛出 ApiError");
    } catch (error) {
      const apiError = error as ApiError;
      expect(apiError.kind).toBe("serialization");
      expect(apiError.httpStatus).toBe(502);
    }
  });
});

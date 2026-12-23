/**
 * 调用记录 / 调用链路 API 层的断言。
 *
 * 关注三件事：
 *   ① **路径形态**：列表是 B 类路径（带 `project_id`），链路详情是 **C 类**短路径
 *      （`/v1/calls/{trace_id}`，服务端反查归属项目——C-32 / AI-02）。
 *      前端**不能**自造 `/v1/projects/{id}/calls/{trace_id}`：那个端点在契约里不存在。
 *   ② **筛选只在服务端**：条件翻译成查询参数，前端不拉全量再本地过滤（CV-05）。
 *   ③ **未知参数不外发**：未设置的筛选**不拼进** query string——
 *      后端对未知查询参数返回 `10001`（`rejectUnknownKeys`）。
 */
import { describe, expect, it, vi } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { getCallTrace, listCalls } from "../../src/api/calls";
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

function clientWith(fetchImpl: ReturnType<typeof vi.fn>): ApiClient {
  return new ApiClient({ getAccessToken: () => "token", fetchImpl });
}

describe("调用记录 API", () => {
  it("列表端点带 project_id，并把筛选翻译成查询参数", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(okEnvelope({ items: [], page: 1, page_size: 20, total: 0, has_next: false })),
    );

    await listCalls(clientWith(fetchImpl), "prj_1", {
      page: 2,
      page_size: 20,
      result: "biz_error",
      call_kind: "invoke",
      agent_id: "agt_1",
      capability: "review_text",
      range_start: "2026-12-12T00:00:00.000Z",
      range_end: "2026-12-13T00:00:00.000Z",
    });

    const [url] = fetchImpl.mock.calls[0] as unknown as [string];
    expect(url).toContain("/v1/projects/prj_1/calls?");
    const query = new URL(url, "http://localhost").searchParams;
    expect(query.get("page")).toBe("2");
    expect(query.get("page_size")).toBe("20");
    expect(query.get("result")).toBe("biz_error");
    expect(query.get("call_kind")).toBe("invoke");
    expect(query.get("agent_id")).toBe("agt_1");
    expect(query.get("capability")).toBe("review_text");
    expect(query.get("range_start")).toBe("2026-12-12T00:00:00.000Z");
    expect(query.get("range_end")).toBe("2026-12-13T00:00:00.000Z");
  });

  it("未设置的筛选不拼进 query string（后端对未知参数返回 10001）", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(okEnvelope({ items: [], page: 1, page_size: 20, total: 0, has_next: false })),
    );

    await listCalls(clientWith(fetchImpl), "prj_1", { page: 1, result: undefined });

    const [url] = fetchImpl.mock.calls[0] as unknown as [string];
    expect(url).toBe("/v1/projects/prj_1/calls?page=1");
  });

  it("链路详情走 C 类短路径，路径里没有 project_id", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(okEnvelope({ trace_id: "tr_x", spans: [] })));

    await getCallTrace(clientWith(fetchImpl), "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8");

    const [url] = fetchImpl.mock.calls[0] as unknown as [string];
    expect(url).toBe("/v1/calls/tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
  });

  it("包络表示失败时抛 ApiError（调用记录不存在）", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        {
          ...okEnvelope(null),
          code: ERROR_CODES.NOT_FOUND,
          message: "调用记录不存在",
          data: null,
        },
        404,
      ),
    );

    await expect(getCallTrace(clientWith(fetchImpl), "tr_x")).rejects.toBeInstanceOf(ApiError);
  });
});

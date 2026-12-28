/**
 * V-12 实时事件流页的行为断言。
 *
 * 覆盖的契约条目：
 * - CV-36：SSE 是 **at-least-once** 投递，同一个 `event_id` 只渲染一行；
 * - CV-37：**不得**假定字段一定存在——缺字段的事件不白屏；
 * - CV-23：通道不可用时**显式报错**，不静默显示空列表；
 * - 断线续传：重连时带 `Last-Event-ID`，且**保留**游标；
 * - 事件类型是 19 种的**闭集**，文案经统一映射表取（VS-27）。
 */
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { EventStreamPage } from "../../src/pages/EventStreamPage";
import {
  failEnvelope,
  jsonResponse,
  renderWithProviders,
  requestUrl,
  sseResponse,
  TEST_PROJECT_ID,
} from "../utils";

const TRACE_ID = "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

const AGENT_ONLINE = {
  event_id: "evt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  event_type: "agent.online",
  occurred_at: "2026-12-12T07:30:00.000Z",
  trace_id: TRACE_ID,
  aggregate: { type: "agent", id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8" },
  payload: { runtime_status: "online" },
};

const CALL_FINISHED = {
  event_id: "evt_02HZY7K9Q2M4N6P8R0T2V4X6Y8",
  event_type: "call.finished",
  occurred_at: "2026-12-12T07:31:00.000Z",
  aggregate: { type: "call", id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8" },
};

/** 构造一个 SSE 帧：`id:` + `data:` + 空行。 */
function frame(event: Record<string, unknown>): string {
  return `id: ${String(event.event_id)}\ndata: ${JSON.stringify(event)}\n\n`;
}

function renderPage(
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  return renderWithProviders(<EventStreamPage />, {
    routePattern: "/projects/:projectId/events",
    route: `/projects/${TEST_PROJECT_ID}/events`,
    fetchImpl,
  });
}

/**
 * 表格里的数据行。
 *
 * **必须限定在 `tbody` 内**查：类型筛选的下拉里也有"智能体上线"这样的
 * **选项文案**（同一个 i18n key），全页面按文案查会两边一起命中，
 * 断言就说不清"到底查的是事件行还是筛选选项"。
 */
function eventRows(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll("tbody tr"));
}

describe("V-12 实时事件流页", () => {
  it("渲染事件行：类型、聚合对象、追踪 ID 链到调用链路", async () => {
    const { container } = renderPage(async () =>
      sseResponse([frame(AGENT_ONLINE)], { keepOpen: true }),
    );

    await waitFor(() => {
      expect(eventRows(container)).toHaveLength(1);
    });

    const row = eventRows(container)[0] as HTMLElement;
    expect(row.textContent).toContain("智能体上线");
    expect(row.textContent).toContain("agt_01HZ");

    const traceLink = screen.getByRole("link", { name: TRACE_ID });
    expect(traceLink.getAttribute("href")).toBe(`/projects/${TEST_PROJECT_ID}/calls/${TRACE_ID}`);
  });

  it("CV-36：同一个 event_id 到达多次只渲染一行", async () => {
    const { container } = renderPage(async () =>
      sseResponse([frame(AGENT_ONLINE), frame(AGENT_ONLINE)], { keepOpen: true }),
    );

    await waitFor(() => {
      expect(eventRows(container)).toHaveLength(1);
    });
  });

  it("通道建立后显示「已连接」", async () => {
    renderPage(async () => sseResponse([frame(AGENT_ONLINE)], { keepOpen: true }));

    expect(await screen.findByText("已连接")).toBeInTheDocument();
  });

  it("重连带上 Last-Event-ID，且保留续传游标", async () => {
    const user = userEvent.setup();
    const inits: (RequestInit | undefined)[] = [];
    renderPage(async (_input, init) => {
      inits.push(init);
      return sseResponse([frame(AGENT_ONLINE)], { keepOpen: true });
    });

    await screen.findByText("智能体上线");

    await user.click(screen.getByRole("button", { name: "重新连接" }));

    await waitFor(() => {
      expect(inits.length).toBeGreaterThanOrEqual(2);
    });

    const last = inits[inits.length - 1];
    const headers = (last?.headers ?? {}) as Record<string, string>;
    // 游标是上一条的 `event_id`——服务端据此从该位置**之后**续传。
    expect(headers["Last-Event-ID"]).toBe(AGENT_ONLINE.event_id);
  });

  it("CV-23：通道不可用时显式报错，不静默显示空列表", async () => {
    renderPage(async () => jsonResponse(failEnvelope(ERROR_CODES.ROLE_FORBIDDEN, "没有权限"), 403));

    expect(await screen.findByText("连接失败")).toBeInTheDocument();
    // 错误态必须给出 trace_id（VS-20）。
    expect(screen.getByText("tr_failed")).toBeInTheDocument();
    // 通道坏了不是"暂时没有事件"——不能同时摆一个空态。
    expect(screen.queryByText("还没有收到事件")).not.toBeInTheDocument();
  });

  it("CV-37：缺字段的事件不白屏，缺失显示为 —", async () => {
    const { container } = renderPage(async () =>
      sseResponse([frame({ event_id: "evt_03HZY7K9Q2M4N6P8R0T2V4X6Y8" })], { keepOpen: true }),
    );

    // 事件没有 event_type / trace_id / payload：照样渲染出一行。
    await waitFor(() => {
      expect(eventRows(container)).toHaveLength(1);
    });
    // 缺失的值显示为 `—`，不是空白、也不是 `undefined`。
    expect((eventRows(container)[0] as HTMLElement).textContent).toContain("—");
  });

  it("不同的事件各占一行", async () => {
    const { container } = renderPage(async () =>
      sseResponse([frame(AGENT_ONLINE), frame(CALL_FINISHED)], { keepOpen: true }),
    );

    await waitFor(() => {
      expect(eventRows(container)).toHaveLength(2);
    });
    // 最新的事件排在最前。
    expect((eventRows(container)[0] as HTMLElement).textContent).toContain("调用结束");
    expect((eventRows(container)[1] as HTMLElement).textContent).toContain("智能体上线");
  });

  it("订阅类型筛选走服务端：event_types 进查询串", async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    renderPage(async (input) => {
      seen.push(requestUrl(input));
      return sseResponse([frame(AGENT_ONLINE)], { keepOpen: true });
    });

    await screen.findByText("智能体上线");

    await user.selectOptions(screen.getByLabelText("事件类型"), "call.finished");

    await waitFor(() => {
      expect(seen.some((url) => url.includes("event_types=call.finished"))).toBe(true);
    });
  });
});

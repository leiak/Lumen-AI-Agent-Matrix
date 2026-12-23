/**
 * V-05b 调用链路页的行为断言。
 *
 * 覆盖的契约条目：
 * - CV-21：跨度渲染**降级安全**——缺 `name` 显示 `span`；缺 `start_time` 排最后并标
 *   "时间缺失"；缺 `duration_ms` 显示 `—` 而非 `0 ms`；渲染永不抛错。
 * - CV-21a：`span_id` 是平台自己的 `call_…` id（**不是** W3C 16 位 hex），
 *   前端**不得**因此丢弃该跨度。
 * - CV-06：耗时为 `0` 与耗时**缺失**是两件事。
 * - VS-15 / VS-26：图旁边必须有**等价表格**，且图表的 `aria-label` 摘要由数据生成。
 * - VS-20：错误态展示 `trace_id`，不展示 `details` 原始 JSON。
 */
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { CallTracePage } from "../../src/pages/CallTracePage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  TEST_PROJECT_ID,
} from "../utils";

const TRACE_ID = "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const AGENT_ID = "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

const ROOT_SPAN = {
  span_id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  name: "agent.invoke",
  service: "agentvisor-invoke",
  agent_id: AGENT_ID,
  capability: "review_text",
  start_time: "2026-12-12T07:30:00.000Z",
  duration_ms: 120,
  status: "ok",
  attributes: { "agentvisor.capability": "review_text" },
};

const CHILD_SPAN = {
  span_id: "call_02HZY7K9Q2M4N6P8R0T2V4X6Y8",
  parent_span_id: ROOT_SPAN.span_id,
  name: "model.call",
  service: "agentvisor-model",
  start_time: "2026-12-12T07:30:00.020Z",
  duration_ms: 80,
  status: "ok",
};

const NO_NAME_SPAN = {
  span_id: "call_03HZY7K9Q2M4N6P8R0T2V4X6Y8",
  start_time: "2026-12-12T07:30:00.100Z",
  duration_ms: 10,
};

const NO_TIME_SPAN = {
  span_id: "call_04HZY7K9Q2M4N6P8R0T2V4X6Y8",
  name: "late.span",
  duration_ms: 5,
};

const NO_DURATION_SPAN = {
  span_id: "call_05HZY7K9Q2M4N6P8R0T2V4X6Y8",
  name: "no.duration",
  start_time: "2026-12-12T07:30:00.050Z",
};

const ZERO_DURATION_SPAN = {
  span_id: "call_06HZY7K9Q2M4N6P8R0T2V4X6Y8",
  name: "instant",
  start_time: "2026-12-12T07:30:00.060Z",
  duration_ms: 0,
};

const SPANS = [
  ROOT_SPAN,
  CHILD_SPAN,
  NO_NAME_SPAN,
  NO_TIME_SPAN,
  NO_DURATION_SPAN,
  ZERO_DURATION_SPAN,
];

function traceBody(spans: unknown[]): Record<string, unknown> {
  return okEnvelope({ trace_id: TRACE_ID, spans });
}

/**
 * 定位某个跨度所在的行。
 *
 * 跨度 ID 在表里是**等宽截断**的（§7.2），行文本里没有全值，
 * 所以按"**跨度 ID 列**里的 title"定位。
 *
 * 为什么限定在第一列：`parent_span_id` 那一列也会带上同样的 title
 * （子跨度的父 ID 就是父跨度自己的 ID），全表按 title 查会一次命中两个元素。
 */
function rowOf(spanId: string): HTMLElement {
  const table = screen.getByRole("table");
  for (const row of within(table).getAllByRole("row")) {
    const cells = within(row).queryAllByRole("cell");
    const first = cells[0];
    if (first !== undefined && within(first).queryByTitle(spanId) !== null) {
      return row;
    }
  }
  throw new Error(`找不到跨度 ${spanId} 所在的行`);
}

/** 表头文字 → 列序号。 */
function columnIndex(label: string): number {
  const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent);
  const index = headers.indexOf(label);
  if (index < 0) {
    throw new Error(`表格里没有「${label}」这一列`);
  }
  return index;
}

function cellText(row: HTMLElement, label: string): string {
  const cells = within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent ?? "");
  return cells[columnIndex(label)] ?? "";
}

function renderPage(spans: unknown[] = SPANS) {
  return renderWithProviders(<CallTracePage />, {
    routePattern: "/projects/:projectId/calls/:traceId",
    route: `/projects/${TEST_PROJECT_ID}/calls/${TRACE_ID}`,
    fetchImpl: async () => jsonResponse(traceBody(spans)),
  });
}

describe("V-05b 调用链路页", () => {
  it("标题是追踪 ID，旁边有复制按钮", async () => {
    renderPage();

    expect(await screen.findByRole("heading", { level: 1, name: TRACE_ID })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制追踪 ID" })).toBeInTheDocument();
  });

  it("等价表格逐列渲染跨度字段（§7.2）", async () => {
    renderPage();

    await screen.findByRole("table");

    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent);
    for (const label of [
      "跨度 ID",
      "父跨度 ID",
      "跨度名",
      "所属服务",
      "智能体",
      "能力",
      "开始时间",
      "耗时",
      "状态",
      "属性",
    ]) {
      expect(headers).toContain(label);
    }

    const row = rowOf(ROOT_SPAN.span_id);
    expect(cellText(row, "跨度名")).toContain("agent.invoke");
    expect(cellText(row, "所属服务")).toContain("agentvisor-invoke");
    expect(cellText(row, "能力")).toContain("review_text");
  });

  it("智能体列是链接，指向智能体详情", async () => {
    renderPage();

    await screen.findByRole("table");

    const link = screen.getByRole("link", { name: /agt_01HZ/ });
    expect(link.getAttribute("href")).toBe(`/projects/${TEST_PROJECT_ID}/agents/${AGENT_ID}`);
  });

  it("CV-21：缺跨度名时显示 span，不抛错", async () => {
    renderPage();

    await screen.findByRole("table");

    expect(cellText(rowOf(NO_NAME_SPAN.span_id), "跨度名")).toContain("span");
  });

  it("CV-21：缺开始时间的跨度排到最后并标「时间缺失」", async () => {
    renderPage();

    await screen.findByRole("table");

    const rows = screen.getAllByRole("row").filter((row) => row.tagName === "TR");
    const last = rows[rows.length - 1];
    expect(last).toBeDefined();
    expect(within(last as HTMLElement).getByText("时间缺失")).toBeInTheDocument();
  });

  it("CV-21 / CV-06：缺耗时显示 —，耗时为 0 显示 0 ms", async () => {
    renderPage();

    await screen.findByRole("table");

    expect(cellText(rowOf(NO_DURATION_SPAN.span_id), "耗时")).toBe("—");
    expect(cellText(rowOf(ZERO_DURATION_SPAN.span_id), "耗时")).toBe("0 ms");
  });

  it("CV-21a：span_id 是 call_ 形态也照常渲染（不被丢弃）", async () => {
    renderPage();

    await screen.findByRole("table");

    for (const span of SPANS) {
      // 每个跨度都有自己的一行——一个都没被丢掉。
      expect(rowOf(span.span_id)).toBeInTheDocument();
    }
  });

  it("VS-26：图表有数据生成的摘要，且旁边有等价表格", async () => {
    renderPage();

    await screen.findByRole("table");

    const chart = screen.getByRole("img");
    const summary = chart.getAttribute("aria-label") ?? "";
    expect(summary).not.toBe("");
    expect(summary).toContain("6");
    expect(screen.getAllByRole("table").length).toBeGreaterThan(0);
  });

  it("错误态展示 trace_id，不展示 details 原始 JSON（VS-20）", async () => {
    renderWithProviders(<CallTracePage />, {
      routePattern: "/projects/:projectId/calls/:traceId",
      route: `/projects/${TEST_PROJECT_ID}/calls/${TRACE_ID}`,
      fetchImpl: async () =>
        jsonResponse(
          failEnvelope(ERROR_CODES.ROLE_FORBIDDEN, "没有权限", {
            internal_path: "/srv/app/dist/main.js",
          }),
          403,
        ),
    });

    expect(await screen.findByText("tr_failed")).toBeInTheDocument();
    expect(screen.queryByText(/internal_path/)).not.toBeInTheDocument();
  });
});

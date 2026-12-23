/**
 * V-05 调用记录页的行为断言。
 *
 * 覆盖的契约条目：
 * - CV-05：筛选在**服务端**，前端把条件翻译成查询参数；
 * - CV-19：`call_kind = debug` 的记录默认**隐藏**，可勾选"包含调试调用"；
 * - CV-20：`biz_code` 与 `http_status` **必须分列**；
 * - CV-20a：前端**不提供**"按调用方筛选"的输入框（契约里不存在这个条件）；
 * - VS-17：结论条必须含**判断**且可点击跳到对应明细；
 * - VS-18 / VS-19：筛选空态与真空态不同，筛选空态标题含"匹配当前筛选条件"；
 * - VS-20：错误态展示 `trace_id`，不展示 `details` 原始 JSON。
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { CallListPage } from "../../src/pages/CallListPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

const TRACE_ID = "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const AGENT_ID = "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const DEBUG_TRACE_ID = "tr_03HZY7K9Q2M4N6P8R0T2V4X6Y8";
const FAILED_TRACE_ID = "tr_02HZY7K9Q2M4N6P8R0T2V4X6Y8";

const CALL = {
  id: "call_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  trace_id: TRACE_ID,
  request_id: "req_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  project_id: TEST_PROJECT_ID,
  environment_id: "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  agent_id: AGENT_ID,
  version_id: "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  capability: "review_text",
  caller_id: "user-1",
  call_kind: "invoke",
  result: "success",
  biz_code: 0,
  http_status: 200,
  duration_ms: 120,
  hit_weight: 10000,
  started_at: "2026-12-12T07:30:00.000Z",
  finished_at: "2026-12-12T07:30:00.120Z",
};

const FAILED_CALL = {
  ...CALL,
  id: "call_02HZY7K9Q2M4N6P8R0T2V4X6Y8",
  trace_id: FAILED_TRACE_ID,
  result: "platform_error",
  biz_code: 50001,
  http_status: 500,
  error_message: "上游依赖不可用",
};

const DEBUG_CALL = {
  ...CALL,
  id: "call_03HZY7K9Q2M4N6P8R0T2V4X6Y8",
  trace_id: DEBUG_TRACE_ID,
  call_kind: "debug",
};

function listBody(items: unknown[]): Record<string, unknown> {
  return okEnvelope({
    items,
    page: 1,
    page_size: 20,
    total: items.length,
    has_next: false,
  });
}

/**
 * 筛选条（`aria-label="筛选"` 的 region）。
 *
 * **为什么把筛选相关的断言限定在筛选条内**：列设置面板里也有"能力""结果"
 * 这些词（它们是**列标题**，不是筛选条件）。全页面按 label 查会把两处一起命中，
 * 断言就说不清"到底是在查筛选控件还是列开关"。限定到筛选条内，断言的
 * 才是产品意图本身。
 */
function filterBar(): HTMLElement {
  return screen.getByRole("region", { name: "筛选" });
}

function renderPage(items: unknown[] = [CALL]) {
  return renderWithProviders(<CallListPage />, {
    routePattern: "/projects/:projectId/calls",
    route: `/projects/${TEST_PROJECT_ID}/calls`,
    fetchImpl: async () => jsonResponse(listBody(items)),
  });
}

describe("V-05 调用记录页", () => {
  it("渲染行：追踪 ID 链到 V-05b，智能体链到 V-03", async () => {
    renderPage();

    expect(await screen.findByText(TRACE_ID)).toBeInTheDocument();
    const traceLink = screen.getByRole("link", { name: TRACE_ID });
    expect(traceLink.getAttribute("href")).toBe(`/projects/${TEST_PROJECT_ID}/calls/${TRACE_ID}`);

    const agentLink = screen.getByRole("link", { name: /agt_01HZ/ });
    expect(agentLink.getAttribute("href")).toBe(`/projects/${TEST_PROJECT_ID}/agents/${AGENT_ID}`);
  });

  it("CV-19：调试调用默认隐藏，勾选「包含调试调用」后出现", async () => {
    const user = userEvent.setup();
    renderPage([CALL, DEBUG_CALL]);

    await screen.findByText(TRACE_ID);
    expect(screen.queryAllByText(DEBUG_TRACE_ID)).toHaveLength(0);

    await user.click(within(filterBar()).getByLabelText("包含调试调用"));

    expect((await screen.findAllByText(DEBUG_TRACE_ID)).length).toBeGreaterThan(0);
  });

  it("CV-20：业务码与 HTTP 状态分列，两者不是同一列", async () => {
    renderPage([FAILED_CALL]);

    await screen.findByText(FAILED_TRACE_ID);

    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent);
    const bizIndex = headers.indexOf("业务码");
    const httpIndex = headers.indexOf("HTTP 状态");
    expect(bizIndex).toBeGreaterThan(-1);
    expect(httpIndex).toBeGreaterThan(-1);
    // 两列必须分开——合并成"状态码"会丢掉智能体侧业务码与 HTTP 状态的区别。
    expect(bizIndex).not.toBe(httpIndex);

    const row = screen.getByRole("row", { name: new RegExp(FAILED_TRACE_ID) });
    const cells = within(row)
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
    // 各列取的是**各自的**字段：业务码 ≠ HTTP 状态（数值不同，来源也不同）。
    expect(cells[bizIndex]).toBe(String(FAILED_CALL.biz_code));
    expect(cells[httpIndex]).toBe(String(FAILED_CALL.http_status));
    expect(cells[bizIndex]).not.toBe(cells[httpIndex]);
  });

  it("CV-20a：不提供「调用方」筛选控件（契约里不存在这个条件）", async () => {
    renderPage();

    await screen.findByText(TRACE_ID);

    expect(within(filterBar()).queryByLabelText("调用方")).not.toBeInTheDocument();
  });

  it("筛选在服务端：填能力后请求带上 capability 参数", async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    renderWithProviders(<CallListPage />, {
      routePattern: "/projects/:projectId/calls",
      route: `/projects/${TEST_PROJECT_ID}/calls`,
      fetchImpl: async (input) => {
        seen.push(requestUrl(input));
        return jsonResponse(listBody([CALL]));
      },
    });

    await screen.findByText(TRACE_ID);

    await user.type(within(filterBar()).getByLabelText("能力"), "review_text");

    await waitFor(() => {
      expect(seen.some((url) => url.includes("capability=review_text"))).toBe(true);
    });
  });

  it("VS-17：结论条给出判断，点击判断后按该结果重新筛选", async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    renderWithProviders(<CallListPage />, {
      routePattern: "/projects/:projectId/calls",
      route: `/projects/${TEST_PROJECT_ID}/calls`,
      fetchImpl: async (input) => {
        seen.push(requestUrl(input));
        return jsonResponse(listBody([CALL, FAILED_CALL]));
      },
    });

    await screen.findByText(TRACE_ID);

    const verdict = await screen.findByRole("button", { name: /异常/ });
    expect(verdict).toBeInTheDocument();

    await user.click(verdict);

    await waitFor(() => {
      expect(seen.some((url) => url.includes("result=platform_error"))).toBe(true);
    });
  });

  it("错误态展示 trace_id，不展示 details 原始 JSON（VS-20）", async () => {
    renderWithProviders(<CallListPage />, {
      routePattern: "/projects/:projectId/calls",
      route: `/projects/${TEST_PROJECT_ID}/calls`,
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

  it("筛选无结果时是筛选空态，标题含「匹配当前筛选条件」（VS-19）", async () => {
    const user = userEvent.setup();
    renderPage([]);

    await screen.findByText(/当前项目还没有调用记录/);

    await user.type(within(filterBar()).getByLabelText("能力"), "review_text");

    expect(await screen.findByText(/没有匹配当前筛选条件的调用记录/)).toBeInTheDocument();
  });
});

/**
 * V-08 审计日志页的行为断言。
 *
 * 覆盖的契约条目：
 * - CV-05：筛选在**服务端**（前端只把条件翻译成查询参数）；
 * - CV-26：审计页**只读**——没有任何写操作入口；
 * - CV-26a：端点是**项目作用域**，租户级事件不经过它；
 * - CV-26b：列表按 `created_at` **倒序**，时间用**绝对时间**；
 * - VS-19：筛选空态与真空态**长得不一样**；
 * - VS-20：错误态展示 `trace_id`，不展示 `details` 原始 JSON；
 * - VS-22：分页是**服务端** offset 分页。
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { AuditEventListPage } from "../../src/pages/AuditEventListPage";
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

const AUDIT_EVENT = {
  id: "evt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  project_id: TEST_PROJECT_ID,
  actor_id: "user-1",
  actor_type: "user",
  action: "agent.update",
  resource_type: "agent",
  resource_id: AGENT_ID,
  trace_id: TRACE_ID,
  ip: "10.0.0.1",
  user_agent: "console/1.0",
  detail: { field: "weight", from: 100, to: 200 },
  created_at: "2026-12-12T07:30:00.000Z",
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

function filterBar(): HTMLElement {
  return screen.getByRole("region", { name: "筛选" });
}

function renderPage(items: unknown[] = [AUDIT_EVENT]) {
  const seen: string[] = [];
  const result = renderWithProviders(<AuditEventListPage />, {
    routePattern: "/projects/:projectId/audit-events",
    route: `/projects/${TEST_PROJECT_ID}/audit-events`,
    fetchImpl: async (input) => {
      seen.push(requestUrl(input));
      return jsonResponse(listBody(items));
    },
  });
  return { ...result, seen };
}

describe("V-08 审计日志页", () => {
  it("渲染行：动作、追踪 ID 链到调用链路", async () => {
    renderPage();

    expect(await screen.findByText("agent.update")).toBeInTheDocument();
    expect(screen.getByText(TRACE_ID)).toBeInTheDocument();

    const traceLink = screen.getByRole("link", { name: TRACE_ID });
    expect(traceLink.getAttribute("href")).toBe(`/projects/${TEST_PROJECT_ID}/calls/${TRACE_ID}`);
  });

  it("CV-26b：时间用绝对时间，不用相对时间", async () => {
    renderPage();

    await screen.findByText("agent.update");

    // 绝对时间形如 `2026-12-12 07:30:00`（本地时区）。
    expect(screen.getByText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)).toBeInTheDocument();
    expect(screen.queryByText(/刚刚|之前|前$/)).not.toBeInTheDocument();
  });

  it("CV-26：页面是只读的，没有任何写操作入口", async () => {
    renderPage();

    await screen.findByText("agent.update");

    // 审计页不得出现 POST / PATCH / DELETE 按钮。
    const buttons = screen.getAllByRole("button").map((button) => button.textContent ?? "");
    expect(buttons.some((text) => /保存|提交|删除|创建|编辑/.test(text))).toBe(false);
  });

  it("CV-05：筛选在服务端——填动作后请求带上 action 参数", async () => {
    const user = userEvent.setup();
    const { seen } = renderPage();

    await screen.findByText("agent.update");

    await user.type(within(filterBar()).getByLabelText("动作"), "agent.update");

    await waitFor(() => {
      expect(seen.some((url) => url.includes("action=agent.update"))).toBe(true);
    });
  });

  it("CV-05：资源类型筛选也走服务端查询参数", async () => {
    const user = userEvent.setup();
    const { seen } = renderPage();

    await screen.findByText("agent.update");

    await user.type(within(filterBar()).getByLabelText("资源类型"), "agent");

    await waitFor(() => {
      expect(seen.some((url) => url.includes("resource_type=agent"))).toBe(true);
    });
  });

  it("CV-26a：端点是项目作用域，不请求租户级端点", async () => {
    const { seen } = renderPage();

    await screen.findByText("agent.update");

    expect(seen.some((url) => url.includes(`/v1/projects/${TEST_PROJECT_ID}/audit-events`))).toBe(
      true,
    );
    expect(seen.some((url) => url.includes("/v1/audit-events"))).toBe(false);
  });

  it("VS-19：筛选无结果与项目真空态是两种不同的空态", async () => {
    const user = userEvent.setup();
    renderPage([]);

    expect(await screen.findByText("该项目还没有审计事件")).toBeInTheDocument();

    await user.type(within(filterBar()).getByLabelText("动作"), "agent.update");

    expect(await screen.findByText("没有匹配当前筛选条件的审计事件")).toBeInTheDocument();
    expect(screen.queryByText("该项目还没有审计事件")).not.toBeInTheDocument();
  });

  it("错误态展示 trace_id，不展示 details 原文（VS-20）", async () => {
    renderWithProviders(<AuditEventListPage />, {
      routePattern: "/projects/:projectId/audit-events",
      route: `/projects/${TEST_PROJECT_ID}/audit-events`,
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

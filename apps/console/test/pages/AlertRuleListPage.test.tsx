/**
 * V-07b 告警规则页的行为断言。
 *
 * 覆盖的契约条目：
 * - **CV-24**：`expr` 是平台预置的，**只读**——列表可展示，表单**不可编辑**；
 * - **CV-25**：指标下拉必须来自**指标字典**，且每个指标能看到它的 PromQL 语义；
 * - **CV-01**：前端只做**形状**校验，量纲（阈值范围）交给服务端；
 * - **CV-10**：启停不做乐观更新；
 * - 删除是**级联**操作，必须二次确认。
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { AlertRuleListPage } from "../../src/pages/AlertRuleListPage";
import {
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

const RULE_ID = "alr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const AGENT_ID = "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

const RULE = {
  id: RULE_ID,
  name: "订单错误率",
  target_type: "agent",
  target_id: AGENT_ID,
  metric: "error_rate",
  operator: "gt",
  threshold: 0.05,
  window_sec: 300,
  severity: "critical",
  channels: ["console", "email"],
  expr: 'sum(rate(agent_errors_total{tenant_id="$tenant_id"}[5m]))',
  enabled: true,
  created_at: "2026-12-12T07:30:00.000Z",
};

function listPayload(items: readonly unknown[]): Record<string, unknown> {
  return { items, page: 1, page_size: 20, total: items.length, has_next: false };
}

interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

function renderPage(
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  return renderWithProviders(<AlertRuleListPage />, {
    routePattern: "/projects/:projectId/alert-rules",
    route: `/projects/${TEST_PROJECT_ID}/alert-rules`,
    fetchImpl,
  });
}

describe("V-07b 告警规则页", () => {
  it("渲染 13 个文档列", async () => {
    const { container } = renderPage(async () => jsonResponse(okEnvelope(listPayload([RULE]))));

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const headers = Array.from(container.querySelectorAll("thead th")).map(
      (cell) => cell.textContent,
    );
    // 13 个文档列 + 1 个操作列。
    expect(headers).toHaveLength(14);
    expect(headers).toContain("表达式");
    expect(headers).toContain("窗口（秒）");
  });

  it("CV-24：表达式只读——列表可展开查看，表单里没有输入框", async () => {
    const user = userEvent.setup();
    const { container } = renderPage(async () => jsonResponse(okEnvelope(listPayload([RULE]))));

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    // 列表里能复制到 PromQL（排障要能直接粘到 Prometheus 验证）。
    expect(screen.getByText("查看表达式")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "新建规则" }));

    const dialog = screen.getByRole("dialog");
    // 表单只提供"指标 + 比较符 + 阈值 + 窗口"的声明式组合，
    // **没有**表达式输入框。
    expect(within(dialog).queryByLabelText("表达式")).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText("指标")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("阈值")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("窗口（秒）")).toBeInTheDocument();
  });

  it("CV-25：指标下拉来自指标字典，且每个指标展示 PromQL 语义", async () => {
    const user = userEvent.setup();
    renderPage(async () => jsonResponse(okEnvelope(listPayload([RULE]))));

    await waitFor(() => {
      expect(screen.getByText("查看表达式")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "新建规则" }));

    const dialog = screen.getByRole("dialog");
    const metricSelect = within(dialog).getByLabelText<HTMLSelectElement>("指标");

    // 7 个平台内置能力，一个不多一个不少（指标**不可自由输入**）。
    const options = within(metricSelect).getAllByRole("option");
    expect(options).toHaveLength(7);
    expect(options.map((option) => option.getAttribute("value"))).toEqual([
      "error_rate",
      "p99_latency_ms",
      "qps",
      "heartbeat_lost",
      "offline_duration_sec",
      "inflight",
      "task_fail_rate",
    ]);

    // 字典表列出每个指标的 PromQL 模板——用户据此知道填什么阈值。
    expect(within(dialog).getByText(/agent_errors_total/)).toBeInTheDocument();
    expect(within(dialog).getByText(/histogram_quantile/)).toBeInTheDocument();
  });

  it("CV-01：表单只做形状校验，必填没填时不能提交", async () => {
    const user = userEvent.setup();
    renderPage(async () => jsonResponse(okEnvelope(listPayload([RULE]))));

    await waitFor(() => {
      expect(screen.getByText("查看表达式")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "新建规则" }));

    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "确认" });
    // 名称与阈值都还没填 → 不能提交。
    expect(confirm).toBeDisabled();

    await user.type(within(dialog).getByLabelText("名称"), "新规则");
    await user.type(within(dialog).getByLabelText("阈值"), "0.1");

    await waitFor(() => {
      expect(within(dialog).getByRole("button", { name: "确认" })).toBeEnabled();
    });
  });

  it("停用规则：PATCH 全量字段，且不带 expr", async () => {
    const user = userEvent.setup();
    const recorded: Recorded[] = [];
    renderPage(async (input, init) => {
      const method = init?.method ?? "GET";
      const url = requestUrl(input);
      recorded.push({
        method,
        url,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (method === "PATCH") {
        return jsonResponse(okEnvelope({ ...RULE, enabled: false }));
      }
      return jsonResponse(okEnvelope(listPayload([RULE])));
    });

    await waitFor(() => {
      expect(screen.getByRole("checkbox", { name: /启用/ })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("checkbox", { name: /启用/ }));

    await waitFor(() => {
      expect(recorded.some((item) => item.method === "PATCH")).toBe(true);
    });

    const patch = recorded.find((item) => item.method === "PATCH");
    const body = patch?.body as Record<string, unknown>;
    expect(patch?.url).toContain(`/alert-rules/${RULE_ID}`);
    // 更新接口要求全量字段（启停也不例外）。
    expect(body["name"]).toBe("订单错误率");
    expect(body["metric"]).toBe("error_rate");
    expect(body["operator"]).toBe("gt");
    expect(body["threshold"]).toBe(0.05);
    expect(body["window_sec"]).toBe(300);
    expect(body["severity"]).toBe("critical");
    expect(body["enabled"]).toBe(false);
    // **不**带 expr：它是平台预置的（R-07）。
    expect(body).not.toHaveProperty("expr");
  });

  it("删除规则：先二次确认，确认后才发 DELETE", async () => {
    const user = userEvent.setup();
    const recorded: Recorded[] = [];
    renderPage(async (input, init) => {
      const method = init?.method ?? "GET";
      recorded.push({ method, url: requestUrl(input), body: undefined });
      if (method === "DELETE") {
        return jsonResponse(okEnvelope({ rule_id: RULE_ID, cascade: 2 }));
      }
      return jsonResponse(okEnvelope(listPayload([RULE])));
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "删除" })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "删除" }));

    // 二次确认框出现了，但**还没有**发删除请求。
    expect(await screen.findByText("删除告警规则")).toBeInTheDocument();
    expect(recorded.some((item) => item.method === "DELETE")).toBe(false);

    await user.click(screen.getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(recorded.some((item) => item.method === "DELETE")).toBe(true);
    });
  });

  it("列表为空时给真空态文案", async () => {
    renderPage(async () => jsonResponse(okEnvelope(listPayload([]))));

    expect(await screen.findByText("该项目还没有告警规则")).toBeInTheDocument();
  });
});

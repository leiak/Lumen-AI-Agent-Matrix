/**
 * V-07 告警中心的行为断言。
 *
 * 覆盖的契约条目：
 * - **CV-10**：确认**不做乐观更新**——服务端确认之前，行状态保持原样；
 * - 告警状态机：`resolved` 是终态，**不渲染**「确认」按钮（那是一个注定 409 的请求）；
 * - **CV-04 / CV-05**：状态与严重级别走**服务端**过滤；
 * - **VS-19**：筛选空态与真空态必须长得不一样；
 * - **VS-20**：错误态给出 `trace_id`。
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { AlertListPage } from "../../src/pages/AlertListPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

const FIRING_ALERT = {
  id: "alt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  rule_id: "alr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  target_type: "agent",
  target_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  severity: "critical",
  status: "firing",
  message: "错误率超过阈值",
  metric_value: 0.42,
  started_at: "2026-12-12T07:30:00.000Z",
};

const RESOLVED_ALERT = {
  id: "alt_02HZY7K9Q2M4N6P8R0T2V4X6Y8",
  rule_id: "alr_02HZY7K9Q2M4N6P8R0T2V4X6Y8",
  target_type: "agent",
  target_id: "agt_02HZY7K9Q2M4N6P8R0T2V4X6Y8",
  severity: "info",
  status: "resolved",
  message: "心跳短暂丢失后恢复",
  metric_value: 1,
  started_at: "2026-12-12T06:00:00.000Z",
  resolved_at: "2026-12-12T06:05:00.000Z",
};

const ACKED_ALERT = {
  id: "alt_03HZY7K9Q2M4N6P8R0T2V4X6Y8",
  rule_id: "alr_03HZY7K9Q2M4N6P8R0T2V4X6Y8",
  severity: "warning",
  status: "acked",
  message: "P99 时延升高",
  started_at: "2026-12-12T05:00:00.000Z",
  ack_by: "user_1",
  ack_at: "2026-12-12T05:10:00.000Z",
};

const ALERTS = [FIRING_ALERT, RESOLVED_ALERT, ACKED_ALERT];

function listPayload(items: readonly unknown[]): Record<string, unknown> {
  return {
    items,
    page: 1,
    page_size: 20,
    total: items.length,
    has_next: false,
  };
}

function renderPage(
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  return renderWithProviders(<AlertListPage />, {
    routePattern: "/projects/:projectId/alerts",
    route: `/projects/${TEST_PROJECT_ID}/alerts`,
    fetchImpl,
  });
}

/** 表格里的数据行。 */
function alertRows(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll("tbody tr"));
}

describe("V-07 告警中心", () => {
  it("渲染 12 列与告警行，严重级别 / 状态走统一映射表", async () => {
    const { container } = renderPage(async () => jsonResponse(okEnvelope(listPayload(ALERTS))));

    await waitFor(() => {
      expect(alertRows(container)).toHaveLength(3);
    });

    const headers = Array.from(container.querySelectorAll("thead th")).map(
      (cell) => cell.textContent,
    );
    expect(headers).toHaveLength(13); // 12 个文档列 + 1 个操作列

    const firingRow = alertRows(container)[0] as HTMLElement;
    expect(firingRow.textContent).toContain("严重");
    expect(firingRow.textContent).toContain("触发中");
    expect(firingRow.textContent).toContain("错误率超过阈值");
  });

  it("只在 firing 的行上渲染「确认」按钮", async () => {
    const { container } = renderPage(async () => jsonResponse(okEnvelope(listPayload(ALERTS))));

    await waitFor(() => {
      expect(alertRows(container)).toHaveLength(3);
    });

    // resolved 是终态（ack 会 409），acked 已经确认过——两者都不该有按钮。
    const buttons = screen.getAllByRole("button", { name: "确认" });
    expect(buttons).toHaveLength(1);

    const firingRow = alertRows(container)[0] as HTMLElement;
    expect(within(firingRow).getByRole("button", { name: "确认" })).toBeInTheDocument();
  });

  it("CV-10：确认不做乐观更新，服务端确认之后才改状态", async () => {
    const user = userEvent.setup();
    let releaseAck: (() => void) | null = null;
    const ackGate = new Promise<void>((resolve) => {
      releaseAck = resolve;
    });
    let acked = false;

    const { container } = renderPage(async (input) => {
      const url = requestUrl(input);
      if (url.includes("/ack")) {
        await ackGate;
        acked = true;
        return jsonResponse(okEnvelope({ ...FIRING_ALERT, status: "acked" }));
      }
      const items = acked
        ? ALERTS.map((alert) =>
            alert.id === FIRING_ALERT.id ? { ...alert, status: "acked" } : alert,
          )
        : ALERTS;
      return jsonResponse(okEnvelope(listPayload(items)));
    });

    await waitFor(() => {
      expect(alertRows(container)).toHaveLength(3);
    });

    await user.click(screen.getByRole("button", { name: "确认" }));

    // 服务端还没回话，行状态**不能**先变成"已确认"——
    // 告警是坏消息，乐观地标成已确认会让人漏掉真实故障。
    await waitFor(() => {
      expect(
        within(alertRows(container)[0] as HTMLElement).getByText("触发中"),
      ).toBeInTheDocument();
    });

    (releaseAck as unknown as () => void)();

    await waitFor(() => {
      expect(
        within(alertRows(container)[0] as HTMLElement).getByText("已确认"),
      ).toBeInTheDocument();
    });
  });

  it("状态与严重级别筛选走服务端", async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    renderPage(async (input) => {
      seen.push(requestUrl(input));
      return jsonResponse(okEnvelope(listPayload(ALERTS)));
    });

    await waitFor(() => {
      expect(seen.length).toBeGreaterThan(0);
    });

    await user.selectOptions(screen.getByLabelText("告警状态"), "firing");

    await waitFor(() => {
      expect(seen.some((url) => url.includes("status=firing"))).toBe(true);
    });
  });

  it("筛选后为空时给「筛选空态」，与真空态区分开", async () => {
    const user = userEvent.setup();
    renderPage(async (input) => {
      const url = requestUrl(input);
      return jsonResponse(okEnvelope(listPayload(url.includes("status=firing") ? [] : ALERTS)));
    });

    // 一开始是有告警的（服务端过滤尚未生效）。
    await waitFor(() => {
      expect(screen.getByText("错误率超过阈值")).toBeInTheDocument();
    });
    expect(screen.queryByText("该项目还没有告警")).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("告警状态"), "firing");

    // VS-19：筛选空态与真空态必须长得不一样。
    expect(await screen.findByText("没有匹配当前筛选条件的告警")).toBeInTheDocument();
    expect(screen.queryByText("该项目还没有告警")).not.toBeInTheDocument();
  });

  it("列表为空时给真空态文案", async () => {
    renderPage(async () => jsonResponse(okEnvelope(listPayload([]))));

    expect(await screen.findByText("该项目还没有告警")).toBeInTheDocument();
  });

  it("查询失败时显示错误态并给出 trace_id", async () => {
    renderPage(async () => jsonResponse(failEnvelope(ERROR_CODES.ROLE_FORBIDDEN, "没有权限"), 403));

    expect(await screen.findByText("加载失败")).toBeInTheDocument();
    expect(screen.getByText("tr_failed")).toBeInTheDocument();
  });
});

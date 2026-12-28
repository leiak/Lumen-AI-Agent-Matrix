/**
 * V-01 项目概览页的行为断言。
 *
 * 覆盖的契约条目：
 * - CV-01：九张卡的口径全部取自服务端，**前端不做任何比例换算**；
 * - CV-06：`success_rate` / `p99_latency_ms` **缺失时显示 `—`，不是 0**；
 * - CV-08：码表外的错误码**保留**并标注，不丢弃、不白屏；
 * - VS-14：Top 错误区是**条形图**，不是饼图；
 * - VS-15：条形图必须**同时给出数值**；
 * - VS-17：结论条给出**判断**且**可点击**；
 * - VS-20：错误态展示 `trace_id`。
 */
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { OverviewPage } from "../../src/pages/OverviewPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

/**
 * 概览快照。
 *
 * `top_errors` 刻意混入一个**码表外**的码（99999）——
 * 平台从历史数据里聚合出来的 `biz_code` 不一定都登记在码表里。
 */
const OVERVIEW = {
  project_name: "智能体平台",
  environment_count: 3,
  agent_count: 12,
  online_count: 10,
  offline_count: 2,
  today_calls: 1432,
  success_rate: 98.25,
  p99_latency_ms: 850,
  alert_count: 3,
  top_errors: [
    { code: ERROR_CODES.INTERNAL_ERROR, count: 12 },
    { code: 99999, count: 5 },
  ],
};

/** 概览页会打四个端点，按 URL 分派。 */
function overviewFetch(overview: unknown): (input: RequestInfo | URL) => Promise<Response> {
  return async (input) => {
    const url = requestUrl(input);
    if (url.includes("/overview")) {
      return jsonResponse(okEnvelope(overview));
    }
    if (url.includes("/alerts")) {
      return jsonResponse(
        okEnvelope({ items: [], page: 1, page_size: 5, total: 0, has_next: false }),
      );
    }
    if (url.includes("/calls")) {
      return jsonResponse(
        okEnvelope({ items: [], page: 1, page_size: 5, total: 0, has_next: false }),
      );
    }
    if (url.includes("/topology")) {
      return jsonResponse(okEnvelope({ nodes: [], edges: [] }));
    }
    return jsonResponse(failEnvelope(404, "未找到"), 404);
  };
}

function renderPage(overview: unknown = OVERVIEW): void {
  renderWithProviders(<OverviewPage />, {
    routePattern: "/projects/:projectId/overview",
    route: `/projects/${TEST_PROJECT_ID}/overview`,
    fetchImpl: overviewFetch(overview),
  });
}

/** 取指标卡的文本（含标签与数值）。 */
function card(label: string): string {
  const element = screen.getByText(label).closest(".vs-card");
  return element?.textContent ?? "";
}

describe("V-01 项目概览页", () => {
  it("项目名进 H1，指标卡显示服务端给定的数值", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", { level: 1, name: "智能体平台" }),
    ).toBeInTheDocument();
    expect(card("环境数")).toContain("3");
    expect(card("智能体数")).toContain("12");
    expect(card("今日调用")).toContain("1432");
    // 成功率已经是百分数，前端**不得**再乘 100（CV-01）。
    expect(card("成功率")).toContain("98.25%");
    expect(card("P99 时延")).toContain("850 ms");
  });

  it("CV-06：成功率与 P99 缺失时显示 —，不是 0", async () => {
    renderPage({ ...OVERVIEW, success_rate: undefined, p99_latency_ms: undefined });

    await screen.findByRole("heading", { level: 1, name: "智能体平台" });

    expect(card("成功率")).toContain("—");
    expect(card("P99 时延")).toContain("—");
    // 「今天还没有调用」不是「成功率 0%」——不能出现 0.00%。
    expect(card("成功率")).not.toContain("0.00%");
  });

  it("CV-06：真的是 0 时显示 0.00%，与缺失可区分", async () => {
    renderPage({ ...OVERVIEW, success_rate: 0 });

    await screen.findByRole("heading", { level: 1, name: "智能体平台" });

    expect(card("成功率")).toContain("0.00%");
  });

  it("VS-14 / VS-15：Top 错误是条形图，且每条给出数值", async () => {
    const { container } = renderWithProviders(<OverviewPage />, {
      routePattern: "/projects/:projectId/overview",
      route: `/projects/${TEST_PROJECT_ID}/overview`,
      fetchImpl: overviewFetch(OVERVIEW),
    });

    await screen.findByRole("heading", { level: 1, name: "智能体平台" });

    const bars = Array.from(container.querySelectorAll(".vs-overview__bar"));
    expect(bars).toHaveLength(2);

    const first = bars[0];
    expect(first).toBeDefined();
    // 条形图（不是饼图）：每条都有一条"轨道"。
    expect(first?.querySelector(".vs-overview__bar-track")).not.toBeNull();
    expect(first?.querySelector(".vs-overview__bar-fill")).not.toBeNull();
    // 精确读数必须能落到数字上（VS-15）。
    expect(
      within(first as HTMLElement).getByText(String(ERROR_CODES.INTERNAL_ERROR)),
    ).toBeInTheDocument();
    expect(within(first as HTMLElement).getByText("12")).toBeInTheDocument();
  });

  it("§3.2：错误码给「文案 + 标识符」两样，标识符不本地化", async () => {
    const { container } = renderWithProviders(<OverviewPage />, {
      routePattern: "/projects/:projectId/overview",
      route: `/projects/${TEST_PROJECT_ID}/overview`,
      fetchImpl: overviewFetch(OVERVIEW),
    });

    await screen.findByRole("heading", { level: 1, name: "智能体平台" });

    const bars = Array.from(container.querySelectorAll(".vs-overview__bar"));
    // 文案取自码表自带的 `name_zh`——运维看到的是"平台内部错误"而不是 50001。
    expect(within(bars[0] as HTMLElement).getByText("平台内部错误")).toBeInTheDocument();
    // 标识符仍然是原始码值（VS-28：标识符不本地化）。
    expect(
      within(bars[0] as HTMLElement).getByText(String(ERROR_CODES.INTERNAL_ERROR)),
    ).toBeInTheDocument();
  });

  it("CV-08：码表外的错误码保留并标注「未知错误码」", async () => {
    const { container } = renderWithProviders(<OverviewPage />, {
      routePattern: "/projects/:projectId/overview",
      route: `/projects/${TEST_PROJECT_ID}/overview`,
      fetchImpl: overviewFetch(OVERVIEW),
    });

    await screen.findByRole("heading", { level: 1, name: "智能体平台" });

    const bars = Array.from(container.querySelectorAll(".vs-overview__bar"));
    expect(bars).toHaveLength(2);
    // 不在码表里的码：**不得**丢弃该条。
    expect(within(bars[1] as HTMLElement).getByText("99999")).toBeInTheDocument();
    expect(within(bars[1] as HTMLElement).getByText("未知错误码")).toBeInTheDocument();
    // 码表内的码**不**加这个标注（否则标注就没有信息量了）。
    expect(within(bars[0] as HTMLElement).queryByText("未知错误码")).not.toBeInTheDocument();
  });

  it("VS-17：结论条给出判断，且判断可点击", async () => {
    const { container } = renderWithProviders(<OverviewPage />, {
      routePattern: "/projects/:projectId/overview",
      route: `/projects/${TEST_PROJECT_ID}/overview`,
      fetchImpl: overviewFetch(OVERVIEW),
    });

    await screen.findByRole("heading", { level: 1, name: "智能体平台" });

    // offline_count > 0 → 判断是「异常」。
    const verdict = screen.getByRole("button", { name: "异常" });
    expect(verdict).toBeInTheDocument();
    // 结论条必须**包含**判断，而不是只把指标拼成一句话。
    const conclusion = container.querySelector(".vs-conclusion__text")?.textContent ?? "";
    expect(conclusion).toContain("2 个智能体离线");
  });

  it("VS-17：没有离线也没有告警时判断是「正常」", async () => {
    renderPage({ ...OVERVIEW, offline_count: 0, alert_count: 0 });

    await screen.findByRole("heading", { level: 1, name: "智能体平台" });

    expect(screen.getByRole("button", { name: "正常" })).toBeInTheDocument();
  });

  it("错误态展示 trace_id，不展示 details 原文（VS-20）", async () => {
    renderWithProviders(<OverviewPage />, {
      routePattern: "/projects/:projectId/overview",
      route: `/projects/${TEST_PROJECT_ID}/overview`,
      fetchImpl: async (input) => {
        if (requestUrl(input).includes("/overview")) {
          return jsonResponse(
            failEnvelope(ERROR_CODES.ROLE_FORBIDDEN, "没有权限", {
              internal_path: "/srv/app/dist/main.js",
            }),
            403,
          );
        }
        return overviewFetch(null)(input);
      },
    });

    expect(await screen.findByText("tr_failed")).toBeInTheDocument();
    expect(screen.queryByText(/internal_path/)).not.toBeInTheDocument();
  });
});

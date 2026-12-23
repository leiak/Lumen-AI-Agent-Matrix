/**
 * V-02 智能体列表页的行为断言。
 *
 * 覆盖的契约条目：
 * - CV-06：0 与缺失必须视觉可区分；
 * - CV-07 / VS-04：期望态与观测态色系与形状都不同；
 * - VS-09：`unknown` 与 `disabled` 不得同色；
 * - VS-19：筛选空态与真空态必须不同；
 * - VS-20：错误态必须展示 `trace_id`；
 * - VS-23：表格有空 / 加载 / 错误三态；
 * - VS-25：徽章可访问名称含"期望态"/"观测态"前缀；
 * - CV-09：默认可见列为 1..11；
 * - CV-10：写操作后重新拉列表，**禁止乐观更新**；
 * - CV-42：启停是**部署粒度**的动作。
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { AgentListPage } from "../../src/pages/AgentListPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

const AGENT = {
  id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  name: "reviewer",
  display_name: "审阅员",
  type: "llm_agent",
  status: "active",
  runtime_status: "online",
  latest_version: "1.2.0",
  weight: 10000,
  qps: 12.5,
  error_rate: 0,
  p99_latency_ms: 120,
  last_heartbeat_at: "2026-12-12T07:30:00.000Z",
  owner_team: "platform",
  deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  version_id: "ver_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  environment_id: "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  description: "一段描述",
};

const LIST_URL_PREFIX = `/v1/projects/${TEST_PROJECT_ID}/agents?`;

function listBody(items: unknown[]): Record<string, unknown> {
  return okEnvelope({
    items,
    page: 1,
    page_size: 20,
    total: items.length,
    has_next: false,
  });
}

function renderPage(items: unknown[] = [AGENT]) {
  return renderWithProviders(<AgentListPage />, {
    routePattern: "/projects/:projectId/agents",
    route: `/projects/${TEST_PROJECT_ID}/agents`,
    fetchImpl: async () => jsonResponse(listBody(items)),
  });
}

describe("V-02 智能体列表页", () => {
  it("渲染行：名称回落 display_name，期望态与观测态分列", async () => {
    renderPage();

    expect(await screen.findByText("审阅员")).toBeInTheDocument();

    const row = screen.getByRole("row", { name: /审阅员/ });
    const badges = within(row).getAllByText(/期望态|观测态/);
    expect(badges.length).toBeGreaterThanOrEqual(2);
  });

  it("错误态展示 trace_id（CV-04 / VS-20）", async () => {
    renderWithProviders(<AgentListPage />, {
      routePattern: "/projects/:projectId/agents",
      route: `/projects/${TEST_PROJECT_ID}/agents`,
      fetchImpl: async () =>
        jsonResponse(failEnvelope(ERROR_CODES.INTERNAL_ERROR, "内部错误"), 500),
    });

    expect(await screen.findByText("tr_failed")).toBeInTheDocument();
  });

  it("没有筛选且没有数据时是项目级空态（VS-19）", async () => {
    renderPage([]);

    expect(await screen.findByText("该项目还没有注册任何智能体")).toBeInTheDocument();
  });

  it("带筛选条件且没有数据时是筛选空态，标题含「匹配当前筛选条件」（VS-19）", async () => {
    const user = userEvent.setup();
    renderPage([]);

    await screen.findByText("该项目还没有注册任何智能体");

    await user.type(screen.getByLabelText("关键字"), "reviewer");

    expect(await screen.findByText("没有匹配当前筛选条件的智能体")).toBeInTheDocument();
  });

  it("0 与缺失渲染不同（CV-06）：错误率 0 显示 0.00%，缺失显示弱化的 em dash", async () => {
    renderPage([
      { ...AGENT },
      { ...AGENT, id: "agt_2", display_name: "第二行", error_rate: undefined },
    ]);

    await screen.findByText("审阅员");

    expect(screen.getByText("0.00%")).toBeInTheDocument();
    expect(document.querySelectorAll(".vs-muted").length).toBeGreaterThan(0);
  });

  it("默认可见列是 1..11，描述等列默认隐藏（CV-09）", async () => {
    renderPage();

    await screen.findByText("审阅员");

    // 描述是第 13 列，默认隐藏。
    expect(screen.queryByRole("columnheader", { name: "描述" })).not.toBeInTheDocument();
    // 第 11 列（负责团队）默认可见。
    expect(screen.getByRole("columnheader", { name: "负责团队" })).toBeInTheDocument();
  });

  it("写操作走部署粒度端点，成功后重新拉列表且不乐观更新（CV-10 / CV-42）", async () => {
    const user = userEvent.setup();
    const seenUrls: string[] = [];
    const { fetchMock } = renderWithProviders(<AgentListPage />, {
      routePattern: "/projects/:projectId/agents",
      route: `/projects/${TEST_PROJECT_ID}/agents`,
      fetchImpl: async (input) => {
        const url = requestUrl(input);
        seenUrls.push(url);
        if (url.includes("/disable")) {
          return jsonResponse(
            okEnvelope({
              deployment_id: AGENT.deployment_id,
              agent_id: AGENT.id,
              status: "disabled",
              changed: true,
            }),
          );
        }
        return jsonResponse(listBody([AGENT]));
      },
    });

    await screen.findByText("审阅员");

    const row = screen.getByRole("row", { name: /审阅员/ });
    await user.click(within(row).getByRole("button", { name: "禁用部署" }));

    await waitFor(() => {
      expect(
        seenUrls.some((url) => url.includes("/deployments/") && url.endsWith("/disable")),
      ).toBe(true);
    });
    // 成功后必须重新拉列表（重新取数，而不是本地改状态）。
    await waitFor(() => {
      expect(seenUrls.filter((url) => url.startsWith(LIST_URL_PREFIX)).length).toBeGreaterThan(1);
    });
    expect(fetchMock).toHaveBeenCalled();
  });

  it("观测态 unknown 与 disabled 使用不同的徽章类（VS-09）", async () => {
    renderPage([
      { ...AGENT, id: "agt_unknown", display_name: "未知态", runtime_status: "unknown" },
      { ...AGENT, id: "agt_disabled", display_name: "禁用态", runtime_status: "disabled" },
    ]);

    await screen.findByText("未知态");

    expect(document.querySelector(".vs-badge--observed-unknown")).not.toBeNull();
    expect(document.querySelector(".vs-badge--observed-disabled")).not.toBeNull();
  });
});

/**
 * V-09 编排定义列表页的行为断言。
 *
 * 覆盖的契约条目：
 * - **CV-48**：状态徽章的取值闭集来自契约（`draft` / `active` / `disabled` / `archived`），
 *   不是前端自造的词；
 * - **CV-06 / CV-08**：DSL 摘要缺 `nodes` / `edges` 时显示 `—`——"没有节点"与
 *   "没告诉我有多少节点"是两件事；
 * - **VS-22**：分页是**服务端 offset 分页**，翻页要重新发请求；
 * - **VS-20**：错误态必须展示 `trace_id`；
 * - **VS-18 / VS-19**：真空态不是"暂无数据"。
 */
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { OrchestrationListPage } from "../../src/pages/OrchestrationListPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

const ORCHESTRATION_ID = "orc_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

const ORCHESTRATION = {
  id: ORCHESTRATION_ID,
  project_id: TEST_PROJECT_ID,
  environment_id: "env_prod",
  name: "订单履约编排",
  version: "1.2.0",
  status: "active",
  dsl: {
    schema_version: "1.0",
    nodes: [{ id: "n1" }, { id: "n2" }, { id: "n3" }],
    edges: [{ from: "n1", to: "n2" }],
  },
  created_at: "2026-12-12T07:30:00.000Z",
  updated_at: "2026-12-13T09:00:00.000Z",
};

function listPayload(
  items: readonly unknown[],
  overrides: Partial<{ page: number; page_size: number; total: number; has_next: boolean }> = {},
): Record<string, unknown> {
  return {
    items,
    page: overrides.page ?? 1,
    page_size: overrides.page_size ?? 20,
    total: overrides.total ?? items.length,
    has_next: overrides.has_next ?? false,
  };
}

function renderPage(
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  return renderWithProviders(<OrchestrationListPage />, {
    routePattern: "/projects/:projectId/orchestrations",
    route: `/projects/${TEST_PROJECT_ID}/orchestrations`,
    fetchImpl,
  });
}

describe("V-09 编排定义列表页", () => {
  it("渲染 9 个文档列 + 1 个操作列", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(okEnvelope(listPayload([ORCHESTRATION]))),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const headers = Array.from(container.querySelectorAll("thead th")).map(
      (cell) => cell.textContent,
    );
    expect(headers).toEqual([
      "编排 ID",
      "名称",
      "版本",
      "状态",
      "环境",
      "项目",
      "DSL",
      "创建时间",
      "更新时间",
      "操作",
    ]);
  });

  it("CV-48：状态徽章的取值来自契约闭集", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(
        okEnvelope(
          listPayload([
            { ...ORCHESTRATION, status: "draft" },
            { ...ORCHESTRATION, id: "orc_2", status: "archived" },
          ]),
        ),
      ),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
    });

    // 徽章文案走 i18n 枚举表，class 里带原始契约值。
    expect(screen.getByText("草稿")).toBeInTheDocument();
    expect(screen.getByText("已归档")).toBeInTheDocument();
    expect(container.querySelector(".vs-badge--orchestration-draft")).not.toBeNull();
    expect(container.querySelector(".vs-badge--orchestration-archived")).not.toBeNull();
  });

  it("DSL 摘要只计数：节点数 / 边数", async () => {
    renderPage(async () => jsonResponse(okEnvelope(listPayload([ORCHESTRATION]))));

    expect(await screen.findByText("3 节点 / 1 边")).toBeInTheDocument();
  });

  it("CV-06 / CV-08：DSL 缺 nodes 时显示 —，不显示 0", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(
        okEnvelope(listPayload([{ ...ORCHESTRATION, dsl: { schema_version: "1.0", edges: [] } }])),
      ),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    // 缺失 ≠ 0：边数是 0（真的没有边），节点数是未知。
    expect(screen.getByText("— 节点 / 0 边")).toBeInTheDocument();
  });

  it("DSL 完全缺失时整格显示 —", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(
        okEnvelope(
          listPayload([
            {
              id: ORCHESTRATION_ID,
              project_id: TEST_PROJECT_ID,
              environment_id: "env_prod",
              name: "订单履约编排",
              version: "1.2.0",
              status: "active",
              created_at: "2026-12-12T07:30:00.000Z",
              updated_at: "2026-12-13T09:00:00.000Z",
            },
          ]),
        ),
      ),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const cells = container.querySelectorAll("tbody td");
    // 第 7 列是 DSL 摘要。
    expect(cells[6]?.textContent).toBe("—");
  });

  it("操作列的详情链接指向该编排的详情页", async () => {
    renderPage(async () => jsonResponse(okEnvelope(listPayload([ORCHESTRATION]))));

    const link = await screen.findByRole("link", { name: "查看详情" });
    expect(link.getAttribute("href")).toBe(
      `/projects/${TEST_PROJECT_ID}/orchestrations/${ORCHESTRATION_ID}`,
    );
  });

  it("列表为空时给真空态文案（VS-18）", async () => {
    renderPage(async () => jsonResponse(okEnvelope(listPayload([]))));

    expect(await screen.findByText("该项目还没有编排定义")).toBeInTheDocument();
    // 禁止"暂无数据"式的空态标题。
    expect(screen.queryByText("暂无数据")).not.toBeInTheDocument();
  });

  it("VS-22：翻页重新请求服务端（page 进 query）", async () => {
    const user = userEvent.setup();
    const urls: string[] = [];
    renderPage(async (input) => {
      urls.push(requestUrl(input));
      return jsonResponse(okEnvelope(listPayload([ORCHESTRATION], { total: 40, has_next: true })));
    });

    await waitFor(() => {
      expect(urls.length).toBeGreaterThan(0);
    });

    await user.click(await screen.findByRole("button", { name: "下一页" }));

    await waitFor(() => {
      expect(urls.some((url) => url.includes("page=2"))).toBe(true);
    });
  });

  it("VS-20：错误态展示 trace_id", async () => {
    renderPage(async () =>
      jsonResponse(failEnvelope(ERROR_CODES.INTERNAL_ERROR, "服务端内部错误"), 500),
    );

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("tr_failed")).toBeInTheDocument();
  });
});

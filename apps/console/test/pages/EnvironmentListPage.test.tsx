/**
 * V-11b 环境设置页的行为断言。
 *
 * 覆盖的契约条目：
 * - **CV-38**：环境 **ID** 与环境 **name** 都要看得见——Manifest 用名字，
 *   调用与部署用 id，用户得能对上；
 * - **创建体与更新体不一样**：`EnvironmentCreate` 收 `name` / `display_name` /
 *   `is_default`，`updateEnvironment` 只收 `display_name` / `config`；
 * - **删除是物理删除**：仍被引用时服务端回 `20012`，控制台原样展示服务端消息
 *   （CV-01：不在前端复刻引用关系）；
 * - **VS-18 / VS-19**：空态不是"暂无数据"；
 * - **VS-20**：错误态展示 `trace_id`。
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { EnvironmentListPage } from "../../src/pages/EnvironmentListPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

const ENVIRONMENT_ID = "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

const ENVIRONMENT = {
  id: ENVIRONMENT_ID,
  project_id: TEST_PROJECT_ID,
  name: "prod",
  display_name: "生产",
  is_default: true,
  config: { region: "cn-north-1" },
  created_at: "2026-12-12T07:30:00.000Z",
  updated_at: "2026-12-13T09:00:00.000Z",
};

interface RecordedCall {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
}

function record(calls: RecordedCall[], input: RequestInfo | URL, init?: RequestInit): RecordedCall {
  const call: RecordedCall = {
    url: requestUrl(input),
    method: init?.method ?? "GET",
    body: init?.body === undefined ? undefined : JSON.parse(init.body as string),
  };
  calls.push(call);
  return call;
}

function renderPage(
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  return renderWithProviders(<EnvironmentListPage />, {
    routePattern: "/projects/:projectId/environments",
    route: `/projects/${TEST_PROJECT_ID}/environments`,
    fetchImpl,
  });
}

describe("V-11b 环境设置页", () => {
  it("渲染 8 个数据列 + 1 个操作列", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(okEnvelope({ items: [ENVIRONMENT] })),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const headers = Array.from(container.querySelectorAll("thead th")).map(
      (cell) => cell.textContent,
    );
    expect(headers).toEqual([
      "环境 ID",
      "所属项目",
      "环境名",
      "展示名",
      "默认环境",
      "环境配置",
      "创建时间",
      "更新时间",
      "操作",
    ]);
  });

  it("CV-38：环境 ID 与环境名同时可见", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(okEnvelope({ items: [ENVIRONMENT] })),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    // 环境名：Manifest 里用的标识。
    expect(screen.getByText("prod")).toBeInTheDocument();
    // 环境 ID：调用与部署用的标识（hover 显示全值）。
    expect(screen.getByTitle(ENVIRONMENT_ID)).toBeInTheDocument();
  });

  it("默认环境用是 / 否表达，不猜布尔语义", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(
        okEnvelope({ items: [ENVIRONMENT, { ...ENVIRONMENT, id: "env_2", is_default: false }] }),
      ),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
    });

    const cells = container.querySelectorAll("tbody td");
    expect(cells[4]?.textContent).toBe("是");
    expect(cells[13]?.textContent).toBe("否");
  });

  it("创建环境只提交 name / display_name / is_default", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      const call = record(calls, input, init);
      if (call.method === "POST") {
        return jsonResponse(okEnvelope(ENVIRONMENT), 201);
      }
      return jsonResponse(okEnvelope({ items: [ENVIRONMENT] }));
    });

    await user.click(await screen.findByRole("button", { name: "新建环境" }));

    await user.type(screen.getByLabelText("环境名"), "staging");
    await user.type(screen.getByLabelText("展示名"), "预发");
    await user.click(screen.getByLabelText("设为默认环境"));
    await user.click(screen.getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(calls.some((call) => call.method === "POST")).toBe(true);
    });

    const post = calls.find((call) => call.method === "POST");
    expect(post?.body).toEqual({ name: "staging", display_name: "预发", is_default: true });
  });

  it("环境名为空时本地拦下，不发请求", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      record(calls, input, init);
      return jsonResponse(okEnvelope({ items: [ENVIRONMENT] }));
    });

    await user.click(await screen.findByRole("button", { name: "新建环境" }));
    await user.click(screen.getByRole("button", { name: "确认" }));

    expect(await screen.findByText("环境名不能为空。")).toBeInTheDocument();
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("编辑只提交 display_name 与 config（不含 name / is_default）", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    const { container } = renderPage(async (input, init) => {
      const call = record(calls, input, init);
      if (call.method === "PATCH") {
        return jsonResponse(okEnvelope(ENVIRONMENT));
      }
      return jsonResponse(okEnvelope({ items: [ENVIRONMENT] }));
    });

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const row = container.querySelector("tbody tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "编辑" }));

    await user.clear(screen.getByLabelText("展示名"));
    await user.type(screen.getByLabelText("展示名"), "生产（新）");
    await user.click(screen.getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(calls.some((call) => call.method === "PATCH")).toBe(true);
    });

    const patch = calls.find((call) => call.method === "PATCH");
    const body = patch?.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["config", "display_name"]);
    expect(body.display_name).toBe("生产（新）");
  });

  it("编辑对话框不提供环境名与默认环境开关（契约的更新体不含它们）", async () => {
    const user = userEvent.setup();
    const { container } = renderPage(async () =>
      jsonResponse(okEnvelope({ items: [ENVIRONMENT] })),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const row = container.querySelector("tbody tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "编辑" }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByLabelText("环境名")).toBeNull();
    expect(within(dialog).queryByLabelText("设为默认环境")).toBeNull();
    expect(within(dialog).getByLabelText("展示名")).toBeInTheDocument();
  });

  it("删除确认后发 DELETE", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    const { container } = renderPage(async (input, init) => {
      const call = record(calls, input, init);
      if (call.method === "DELETE") {
        return jsonResponse(okEnvelope({ id: ENVIRONMENT_ID, project_id: TEST_PROJECT_ID }));
      }
      return jsonResponse(okEnvelope({ items: [ENVIRONMENT] }));
    });

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const row = container.querySelector("tbody tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(calls.some((call) => call.method === "DELETE")).toBe(true);
    });
    expect(calls.find((call) => call.method === "DELETE")?.url).toContain(ENVIRONMENT_ID);
  });

  it("删除被引用时展示服务端的消息（不在前端复刻引用关系）", async () => {
    const user = userEvent.setup();
    const { container } = renderPage(async (_input, init) => {
      const method = init?.method ?? "GET";
      if (method === "DELETE") {
        return jsonResponse(
          failEnvelope(ERROR_CODES.DEPLOYMENT_STATE_INVALID, "环境仍被部署引用，无法删除"),
          409,
        );
      }
      return jsonResponse(okEnvelope({ items: [ENVIRONMENT] }));
    });

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const row = container.querySelector("tbody tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "确认" }));

    expect(await screen.findByText("环境仍被部署引用，无法删除")).toBeInTheDocument();
    // VS-20：错误态必须带 trace_id。
    expect(screen.getByText("tr_failed")).toBeInTheDocument();
  });

  it("列表为空时给真空态文案（VS-18）", async () => {
    renderPage(async () => jsonResponse(okEnvelope({ items: [] })));

    expect(await screen.findByText("该项目还没有环境")).toBeInTheDocument();
    expect(screen.queryByText("暂无数据")).not.toBeInTheDocument();
  });

  it("VS-20：错误态展示 trace_id", async () => {
    renderPage(async () =>
      jsonResponse(failEnvelope(ERROR_CODES.INTERNAL_ERROR, "服务端内部错误"), 500),
    );

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("tr_failed")).toBeInTheDocument();
  });
});

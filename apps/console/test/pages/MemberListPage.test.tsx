/**
 * V-11c 成员管理页的行为断言。
 *
 * 覆盖的契约条目：
 * - **CV-39**：角色下拉的**可选项**必须逐字来自契约闭集
 *   （`project_owner` / `project_admin` / `developer` / `operator` /
 *   `invoker` / `viewer`），前端**不得**自行增删角色名；
 * - **CV-48**：角色徽章的取值闭集来自契约；
 * - **CV-01**：前端**不预判**角色高低——RP-10 的三条硬约束（不得高于操作者、
 *   不授予 `project_owner`、不能动最后一个 owner）由服务端裁决，控制台
 *   原样展示服务端的消息；
 * - **CV-52**：行级入口只在「操作」列；
 * - **VS-20**：错误态展示 `trace_id`。
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { MemberListPage } from "../../src/pages/MemberListPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

const MEMBER_ID = "mem_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const USER_ID = "oidc-bob";

const MEMBER = {
  id: MEMBER_ID,
  project_id: TEST_PROJECT_ID,
  user_id: USER_ID,
  role: "developer",
  created_at: "2026-12-12T07:30:00.000Z",
};

function memberPagePayload(items: readonly unknown[]): Record<string, unknown> {
  return {
    items,
    page: 1,
    page_size: 20,
    total: items.length,
    has_next: false,
  };
}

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
  return renderWithProviders(<MemberListPage />, {
    routePattern: "/projects/:projectId/members",
    route: `/projects/${TEST_PROJECT_ID}/members`,
    fetchImpl,
  });
}

describe("V-11c 成员管理页", () => {
  it("渲染 5 个数据列 + 1 个操作列", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(okEnvelope(memberPagePayload([MEMBER]))),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const headers = Array.from(container.querySelectorAll("thead th")).map(
      (cell) => cell.textContent,
    );
    expect(headers).toEqual(["成员记录 ID", "所属项目", "用户 ID", "角色", "加入时间", "操作"]);
  });

  it("CV-48：角色徽章的取值来自契约闭集", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(
        okEnvelope(
          memberPagePayload([
            { ...MEMBER, id: "mem_1", role: "project_owner" },
            { ...MEMBER, id: "mem_2", role: "project_admin" },
          ]),
        ),
      ),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
    });

    expect(screen.getByText("项目所有者")).toBeInTheDocument();
    expect(screen.getByText("项目管理员")).toBeInTheDocument();
    expect(container.querySelector(".vs-badge--member-project_owner")).not.toBeNull();
    expect(container.querySelector(".vs-badge--member-project_admin")).not.toBeNull();
  });

  it("CV-39：角色下拉有且仅有契约闭集里的 6 个选项", async () => {
    const user = userEvent.setup();
    renderPage(async () => jsonResponse(okEnvelope(memberPagePayload([MEMBER]))));

    await user.click(await screen.findByRole("button", { name: "添加成员" }));

    const select = screen.getByLabelText<HTMLSelectElement>("角色");
    const values = Array.from(select.options).map((option) => option.value);
    expect(values).toEqual([
      "project_owner",
      "project_admin",
      "developer",
      "operator",
      "invoker",
      "viewer",
    ]);
  });

  it("添加成员只提交 role（user_id 走路径）", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      const call = record(calls, input, init);
      if (call.method === "PUT") {
        return jsonResponse(okEnvelope(MEMBER));
      }
      return jsonResponse(okEnvelope(memberPagePayload([MEMBER])));
    });

    await user.click(await screen.findByRole("button", { name: "添加成员" }));

    await user.type(screen.getByLabelText("用户 ID"), "oidc-carol");
    await user.selectOptions(screen.getByLabelText("角色"), "operator");
    await user.click(screen.getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(calls.some((call) => call.method === "PUT")).toBe(true);
    });

    const put = calls.find((call) => call.method === "PUT");
    expect(put?.url).toContain("/members/oidc-carol");
    expect(put?.body).toEqual({ role: "operator" });
  });

  it("用户 ID 为空时本地拦下，不发请求", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      record(calls, input, init);
      return jsonResponse(okEnvelope(memberPagePayload([MEMBER])));
    });

    await user.click(await screen.findByRole("button", { name: "添加成员" }));
    await user.click(screen.getByRole("button", { name: "确认" }));

    expect(await screen.findByText("用户 ID 不能为空。")).toBeInTheDocument();
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });

  it("修改角色复用同一个 PUT 端点", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    const { container } = renderPage(async (input, init) => {
      const call = record(calls, input, init);
      if (call.method === "PUT") {
        return jsonResponse(okEnvelope({ ...MEMBER, role: "operator" }));
      }
      return jsonResponse(okEnvelope(memberPagePayload([MEMBER])));
    });

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const row = container.querySelector("tbody tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "修改角色" }));
    await user.selectOptions(screen.getByLabelText("角色"), "operator");
    await user.click(screen.getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(calls.some((call) => call.method === "PUT")).toBe(true);
    });

    const put = calls.find((call) => call.method === "PUT");
    expect(put?.url).toContain(`/members/${USER_ID}`);
    expect(put?.body).toEqual({ role: "operator" });
  });

  it("CV-01：前端不预判角色高低，选 project_owner 照发，服务端拒绝时展示服务端消息", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      const call = record(calls, input, init);
      if (call.method === "PUT") {
        return jsonResponse(failEnvelope(ERROR_CODES.CONFLICT, "不能移除最后一个项目所有者"), 409);
      }
      return jsonResponse(okEnvelope(memberPagePayload([MEMBER])));
    });

    await user.click(await screen.findByRole("button", { name: "添加成员" }));

    const select = screen.getByLabelText<HTMLSelectElement>("角色");
    // 前端**没有**禁用 project_owner——这个选项是契约闭集里的一员。
    expect(select.options.length).toBe(6);
    await user.selectOptions(select, "project_owner");
    await user.type(screen.getByLabelText("用户 ID"), "oidc-carol");
    await user.click(screen.getByRole("button", { name: "确认" }));

    // 请求**发出去了**——前端没有替服务端做判断。
    await waitFor(() => {
      expect(calls.some((call) => call.method === "PUT")).toBe(true);
    });

    // 服务端的裁决原样展示。
    expect(await screen.findByText("不能移除最后一个项目所有者")).toBeInTheDocument();
    expect(screen.getByText("tr_failed")).toBeInTheDocument();
  });

  it("移除成员发 DELETE", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    const { container } = renderPage(async (input, init) => {
      const call = record(calls, input, init);
      if (call.method === "DELETE") {
        return jsonResponse(
          okEnvelope({ id: MEMBER_ID, project_id: TEST_PROJECT_ID, user_id: USER_ID }),
        );
      }
      return jsonResponse(okEnvelope(memberPagePayload([MEMBER])));
    });

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const row = container.querySelector("tbody tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "移除" }));
    await user.click(screen.getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(calls.some((call) => call.method === "DELETE")).toBe(true);
    });
    expect(calls.find((call) => call.method === "DELETE")?.url).toContain(`/members/${USER_ID}`);
  });

  it("CV-52：行级入口只在操作列", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(okEnvelope(memberPagePayload([MEMBER]))),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const row = container.querySelector("tbody tr") as HTMLElement;
    const buttons = within(row).getAllByRole("button");
    // 只有 IdCell 的复制按钮 + 操作列的两个动作。
    expect(buttons.map((button) => button.textContent)).toEqual(["⧉", "修改角色", "移除"]);
  });

  it("列表为空时给真空态文案（VS-18）", async () => {
    renderPage(async () => jsonResponse(okEnvelope(memberPagePayload([]))));

    expect(await screen.findByText("该项目还没有成员")).toBeInTheDocument();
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

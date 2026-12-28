/**
 * V-11 项目设置页的行为断言。
 *
 * 覆盖的契约条目：
 * - **只读边界**：`ProjectUpdate.additionalProperties: false`——只允许
 *   `display_name` / `description` / `settings` 三个键，`name` / `owner_id` /
 *   `status` 不可改，页面只读展示；
 * - **CV-48**：状态徽章的取值闭集来自契约（`active` / `archived` / `deleted`），
 *   不是前端自造的词；
 * - **CV-10**：**不乐观更新**——保存成功后重新拉详情，输入框里的值不算"已生效"；
 * - **CV-08**：`settings` 是自由形状对象，JSON 不合法时在本地拦下，**不发请求**；
 * - **VS-20**：错误态必须展示 `trace_id`。
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { ProjectSettingsPage } from "../../src/pages/ProjectSettingsPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

const PROJECT = {
  id: TEST_PROJECT_ID,
  name: "order-center",
  display_name: "订单中心",
  description: "履约链路",
  owner_id: "oidc-alice",
  status: "active",
  settings: { rate_limits: { rpm: 100 } },
  created_at: "2026-12-12T07:30:00.000Z",
  updated_at: "2026-12-13T09:00:00.000Z",
};

/** 记录一次请求。 */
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
  return renderWithProviders(<ProjectSettingsPage />, {
    routePattern: "/projects/:projectId/settings",
    route: `/projects/${TEST_PROJECT_ID}/settings`,
    fetchImpl,
  });
}

describe("V-11 项目设置页", () => {
  it("只读展示内部名、拥有者与状态", async () => {
    renderPage(async () => jsonResponse(okEnvelope(PROJECT)));

    expect(await screen.findByText("order-center")).toBeInTheDocument();
    expect(screen.getByText("oidc-alice")).toBeInTheDocument();
    // 状态徽章走 i18n 枚举表，class 里带原始契约值。
    expect(screen.getByText("启用")).toBeInTheDocument();
  });

  it("CV-48：状态徽章的取值来自契约闭集", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(okEnvelope({ ...PROJECT, status: "archived" })),
    );

    expect(await screen.findByText("归档")).toBeInTheDocument();
    expect(container.querySelector(".vs-badge--project-archived")).not.toBeNull();
  });

  it("CV-48：deleted 也是契约闭集里的取值", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(okEnvelope({ ...PROJECT, status: "deleted" })),
    );

    expect(await screen.findByText("已删除")).toBeInTheDocument();
    expect(container.querySelector(".vs-badge--project-deleted")).not.toBeNull();
  });

  it("保存只提交契约允许的三个键（不含 name / owner_id / status）", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      const call = record(calls, input, init);
      if (call.method === "PATCH") {
        return jsonResponse(okEnvelope(PROJECT));
      }
      return jsonResponse(okEnvelope(PROJECT));
    });

    const save = await screen.findByRole("button", { name: "保存" });
    await user.click(save);

    await waitFor(() => {
      expect(calls.some((call) => call.method === "PATCH")).toBe(true);
    });

    const patch = calls.find((call) => call.method === "PATCH");
    const body = patch?.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["description", "display_name", "settings"]);
    expect(body.display_name).toBe("订单中心");
    expect(body.settings).toEqual({ rate_limits: { rpm: 100 } });
  });

  it("CV-10：保存成功后重新拉详情，不做乐观更新", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      const call = record(calls, input, init);
      if (call.method === "PATCH") {
        return jsonResponse(okEnvelope({ ...PROJECT, updated_at: "2026-12-20T00:00:00.000Z" }));
      }
      return jsonResponse(okEnvelope(PROJECT));
    });

    await screen.findByText("order-center");
    const getsBefore = calls.filter((call) => call.method === "GET").length;

    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(calls.filter((call) => call.method === "GET").length).toBeGreaterThan(getsBefore);
    });
  });

  it("编辑后提交的是输入框里的值", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      const call = record(calls, input, init);
      if (call.method === "PATCH") {
        return jsonResponse(okEnvelope(PROJECT));
      }
      return jsonResponse(okEnvelope(PROJECT));
    });

    const displayName = await screen.findByLabelText("展示名");
    await user.clear(displayName);
    await user.type(displayName, "订单中心（生产）");

    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(calls.some((call) => call.method === "PATCH")).toBe(true);
    });
    const patch = calls.find((call) => call.method === "PATCH");
    expect((patch?.body as Record<string, unknown>).display_name).toBe("订单中心（生产）");
  });

  it("CV-08：项目配置不是合法 JSON 时本地拦下，不发请求", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      record(calls, input, init);
      return jsonResponse(okEnvelope(PROJECT));
    });

    const settings = await screen.findByLabelText("项目配置");
    fireEvent.change(settings, { target: { value: "{" } });

    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByText("项目配置必须是合法的 JSON 对象。")).toBeInTheDocument();
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);
  });

  it("项目配置是数组时同样拦下（必须是对象）", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      record(calls, input, init);
      return jsonResponse(okEnvelope(PROJECT));
    });

    const settings = await screen.findByLabelText("项目配置");
    fireEvent.change(settings, { target: { value: "[1, 2]" } });

    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByText("项目配置必须是合法的 JSON 对象。")).toBeInTheDocument();
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);
  });

  it("VS-20：错误态展示 trace_id", async () => {
    renderPage(async () =>
      jsonResponse(failEnvelope(ERROR_CODES.INTERNAL_ERROR, "服务端内部错误"), 500),
    );

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("tr_failed")).toBeInTheDocument();
  });
});

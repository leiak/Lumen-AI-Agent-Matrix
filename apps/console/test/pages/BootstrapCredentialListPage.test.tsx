/**
 * V-13 自举凭证页的行为断言。
 *
 * 覆盖的契约条目：
 * - **AS-22 / CV-45**：明文密钥**只出现一次**，签发前就把爆炸半径摆出来；
 * - **AS-31 / CV-46**：吊销**立即生效**，没有双活窗口——因此页面**没有**"轮换"
 *   按钮，也**不出现**宽限期文案；
 * - **AS-30 / CV-47**：有效期由服务端定死，前端**不**静默截断用户填的
 *   `expires_at`——超限由服务端拒绝；
 * - **CV-48**：状态徽章的取值闭集来自契约（`active` / `revoked` / `expired`）；
 * - **VS-20**：错误态展示 `trace_id`。
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { BootstrapCredentialListPage } from "../../src/pages/BootstrapCredentialListPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

const CREDENTIAL_ID = "bcr_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const PLAINTEXT_KEY = "bsk_live_plaintext_do_not_log";

const CREDENTIAL = {
  id: CREDENTIAL_ID,
  type: "bootstrap",
  scope: "tenant",
  status: "active",
  key_prefix: "bsk_ab12",
  expires_at: "2026-12-24T00:00:00.000Z",
  created_at: "2026-12-12T07:30:00.000Z",
};

function credentialPagePayload(items: readonly unknown[]): Record<string, unknown> {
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
  return renderWithProviders(<BootstrapCredentialListPage />, {
    routePattern: "/projects/:projectId/bootstrap-credentials",
    route: `/projects/${TEST_PROJECT_ID}/bootstrap-credentials`,
    fetchImpl,
  });
}

describe("V-13 自举凭证页", () => {
  it("渲染 8 个数据列 + 1 个操作列", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(okEnvelope(credentialPagePayload([CREDENTIAL]))),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const headers = Array.from(container.querySelectorAll("thead th")).map(
      (cell) => cell.textContent,
    );
    expect(headers).toEqual([
      "凭证 ID",
      "类型",
      "作用域",
      "状态",
      "密钥前缀",
      "过期时间",
      "最近使用",
      "创建时间",
      "操作",
    ]);
  });

  it("CV-48：状态徽章的取值来自契约闭集", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(
        okEnvelope(
          credentialPagePayload([
            { ...CREDENTIAL, id: "bcr_1", status: "revoked" },
            { ...CREDENTIAL, id: "bcr_2", status: "expired" },
          ]),
        ),
      ),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
    });

    expect(screen.getByText("已吊销")).toBeInTheDocument();
    expect(screen.getByText("已过期")).toBeInTheDocument();
    expect(container.querySelector(".vs-badge--bootstrap-revoked")).not.toBeNull();
    expect(container.querySelector(".vs-badge--bootstrap-expired")).not.toBeNull();
  });

  it("CV-06：最近使用缺失时显示 —，不显示 0", async () => {
    const { container } = renderPage(async () =>
      jsonResponse(okEnvelope(credentialPagePayload([CREDENTIAL]))),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const cells = container.querySelectorAll("tbody td");
    expect(cells[6]?.textContent).toBe("—");
  });

  it("CV-45：签发前就把爆炸半径摆出来", async () => {
    const user = userEvent.setup();
    renderPage(async () => jsonResponse(okEnvelope(credentialPagePayload([CREDENTIAL]))));

    await user.click(await screen.findByRole("button", { name: "签发凭证" }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/爆炸半径是整个租户的注册端点/)).toBeInTheDocument();
  });

  it("AS-22：明文只显示一次，确认保存后从页面上消失", async () => {
    const user = userEvent.setup();
    renderPage(async (_input, init) => {
      const method = init?.method ?? "GET";
      if (method === "POST") {
        return jsonResponse(okEnvelope({ ...CREDENTIAL, key: PLAINTEXT_KEY }), 201);
      }
      return jsonResponse(okEnvelope(credentialPagePayload([CREDENTIAL])));
    });

    await user.click(await screen.findByRole("button", { name: "签发凭证" }));
    await user.click(screen.getByRole("button", { name: "确认" }));

    // 明文出现了。
    expect(await screen.findByText(PLAINTEXT_KEY)).toBeInTheDocument();

    // 用户确认已保存之后，明文从 DOM 上撤掉——平台侧再也拿不回来。
    await user.click(screen.getByRole("button", { name: "我已保存" }));
    await waitFor(() => {
      expect(screen.queryByText(PLAINTEXT_KEY)).not.toBeInTheDocument();
    });
  });

  it("CV-47：填了到期时刻就原样提交，不静默截断到服务端上限", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      const call = record(calls, input, init);
      if (call.method === "POST") {
        return jsonResponse(okEnvelope({ ...CREDENTIAL, key: PLAINTEXT_KEY }), 201);
      }
      return jsonResponse(okEnvelope(credentialPagePayload([CREDENTIAL])));
    });

    await user.click(await screen.findByRole("button", { name: "签发凭证" }));

    const expiresInput = screen.getByLabelText("到期时刻（可选）");
    fireEvent.change(expiresInput, { target: { value: "2999-06-15T12:00" } });
    await user.click(screen.getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(calls.some((call) => call.method === "POST")).toBe(true);
    });

    const post = calls.find((call) => call.method === "POST");
    const expiresAt = (post?.body as Record<string, unknown>).expires_at as string;
    expect(typeof expiresAt).toBe("string");
    // 原样送出去——没有截断成"现在 + 服务端 TTL"。
    expect(new Date(expiresAt).getFullYear()).toBe(2999);
  });

  it("CV-46：没有轮换按钮，也没有宽限期文案", async () => {
    const user = userEvent.setup();
    const { container } = renderPage(async () =>
      jsonResponse(okEnvelope(credentialPagePayload([CREDENTIAL]))),
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    // 页面上根本没有"轮换"这个动作——换钥的唯一方式是重新签发一把。
    expect(screen.queryByRole("button", { name: /轮换/ })).not.toBeInTheDocument();

    const row = container.querySelector("tbody tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "吊销" }));

    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("吊销立即生效");
    expect(dialog.textContent).not.toContain("宽限");
  });

  it("吊销发 DELETE", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    const { container } = renderPage(async (input, init) => {
      const call = record(calls, input, init);
      if (call.method === "DELETE") {
        return jsonResponse(
          okEnvelope({ credential_id: CREDENTIAL_ID, status: "revoked", changed: true }),
        );
      }
      return jsonResponse(okEnvelope(credentialPagePayload([CREDENTIAL])));
    });

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    });

    const row = container.querySelector("tbody tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "吊销" }));
    await user.click(screen.getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(calls.some((call) => call.method === "DELETE")).toBe(true);
    });
    expect(calls.find((call) => call.method === "DELETE")?.url).toContain(CREDENTIAL_ID);
  });

  it("列表为空时给真空态文案（VS-18）", async () => {
    renderPage(async () => jsonResponse(okEnvelope(credentialPagePayload([]))));

    expect(await screen.findByText("还没有自举凭证")).toBeInTheDocument();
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

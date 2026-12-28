/**
 * V-10 注册向导的行为断言。
 *
 * 覆盖的契约条目：
 * - **C-70**：幂等键走 **`Idempotency-Key` 请求头**，**不进请求体**
 *   （`RegisterRequest` 是 `additionalProperties: false`）；
 * - **CV-01**：前端**不复刻** R-01 ~ R-12，跨字段规则一律由服务端裁决；
 * - **CV-41**：dry-run 错误**逐条**呈现，第 1 条展开、其余折叠，路径可跳转；
 * - **CV-29**：入向凭证明文**只显示一次**，关闭后从页面上消失；
 * - **CV-30**：注册失败路径**不读**凭证字段；
 * - **CV-12**：`dangerous` 徽章/提示**不得**被隐藏；
 * - **CV-48**：枚举闭集逐字取自契约（schema_version / agent.type / protocol / auth.type / status / credential.type）；
 * - **VS-20**：错误态展示 `trace_id`。
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { AgentRegistrationPage } from "../../src/pages/AgentRegistrationPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

const PLAINTEXT_KEY = "ak_live_plaintext_do_not_log";

interface RecordedCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

function record(calls: RecordedCall[], input: RequestInfo | URL, init?: RequestInit): RecordedCall {
  const call: RecordedCall = {
    url: requestUrl(input),
    method: init?.method ?? "GET",
    headers: (init?.headers ?? {}) as Record<string, string>,
    body: init?.body === undefined ? undefined : JSON.parse(init.body as string),
  };
  calls.push(call);
  return call;
}

function registerPayload(): Record<string, unknown> {
  return {
    agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    version_id: "ver_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    instance_id: "ins_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    environment_id: "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    status: "enabled",
    credential: { type: "api_key", key: PLAINTEXT_KEY },
  };
}

function renderPage(
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  return renderWithProviders(<AgentRegistrationPage />, {
    routePattern: "/projects/:projectId/agents/register",
    route: `/projects/${TEST_PROJECT_ID}/agents/register`,
    fetchImpl,
  });
}

/** 走到最后一步（确认与提交），那里才有「校验 / 提交」按钮。 */
async function gotoConfirmStep(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole("button", { name: "8. 确认与提交" }));
}

describe("V-10 注册向导", () => {
  it("渲染 8 个步骤，默认停在第 1 步", async () => {
    renderPage(async () => jsonResponse(okEnvelope(null)));

    const steps = screen.getAllByRole("button", { name: /^\d+\. / });
    expect(steps).toHaveLength(8);
    expect(screen.getByRole("heading", { name: "基本信息" })).toBeInTheDocument();
    expect(steps[0]?.getAttribute("aria-current")).toBe("step");
  });

  it("步骤条可以点着跳", async () => {
    const user = userEvent.setup();
    renderPage(async () => jsonResponse(okEnvelope(null)));

    await user.click(screen.getByRole("button", { name: "3. 接入配置" }));
    expect(screen.getByRole("heading", { name: "接入配置" })).toBeInTheDocument();
  });

  it("校验请求打到 validate 端点，请求体只有 manifest 一个键", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      record(calls, input, init);
      return jsonResponse(okEnvelope({ valid: true }));
    });

    await gotoConfirmStep(user);
    await user.click(screen.getByRole("button", { name: "校验（不落库）" }));

    await waitFor(() => {
      expect(calls.some((call) => call.url.includes("/agents/validate"))).toBe(true);
    });

    const call = calls.find((entry) => entry.url.includes("/agents/validate"));
    expect(call?.url).toBe(`/v1/projects/${TEST_PROJECT_ID}/agents/validate`);
    expect(call?.method).toBe("POST");
    // `RegisterRequest` 是 `additionalProperties: false` —— 多送一个键就被拒绝。
    expect(Object.keys(call?.body as Record<string, unknown>)).toEqual(["manifest"]);
    expect(call?.body).not.toHaveProperty("dry_run");
  });

  it("C-70：幂等键走请求头，不进请求体", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      record(calls, input, init);
      return jsonResponse(okEnvelope(registerPayload()), 201);
    });

    await gotoConfirmStep(user);
    await user.click(screen.getByRole("button", { name: "提交注册" }));

    await waitFor(() => {
      expect(calls.some((call) => call.url.includes("/agents/register"))).toBe(true);
    });

    const call = calls.find((entry) => entry.url.includes("/agents/register"));
    expect(call?.headers["Idempotency-Key"]).toBeTruthy();
    expect(call?.body).not.toHaveProperty("Idempotency-Key");
    expect(Object.keys(call?.body as Record<string, unknown>)).toEqual(["manifest"]);
  });

  it("C-70：Manifest 一改，幂等键就换一把", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      record(calls, input, init);
      return jsonResponse(okEnvelope(registerPayload()), 201);
    });

    await gotoConfirmStep(user);
    await user.click(screen.getByRole("button", { name: "提交注册" }));
    await waitFor(() => {
      expect(calls.filter((call) => call.url.includes("/agents/register"))).toHaveLength(1);
    });

    // 改草稿 → 换键（同一把键配不同的 body 会被服务端判成冲突）。
    await user.click(screen.getByRole("button", { name: "1. 基本信息" }));
    fireEvent.change(screen.getByLabelText("智能体名"), { target: { value: "changed-agent" } });
    await gotoConfirmStep(user);
    await user.click(screen.getByRole("button", { name: "提交注册" }));

    await waitFor(() => {
      expect(calls.filter((call) => call.url.includes("/agents/register"))).toHaveLength(2);
    });
    const registers = calls.filter((call) => call.url.includes("/agents/register"));
    expect(registers[0]?.headers["Idempotency-Key"]).not.toBe(
      registers[1]?.headers["Idempotency-Key"],
    );
  });

  it("CV-41：错误逐条列出，第 1 条展开、其余折叠", async () => {
    const user = userEvent.setup();
    const { container } = renderPage(async () =>
      jsonResponse(
        okEnvelope({
          valid: false,
          errors: [
            { path: "/agent/name", keyword: "pattern", message: "名称必须小写开头", code: 20001 },
            {
              path: "/runtime/base_url",
              keyword: "R-07",
              message: "生产环境必须使用 https",
              code: 20006,
            },
          ],
        }),
      ),
    );

    await gotoConfirmStep(user);
    await user.click(screen.getByRole("button", { name: "校验（不落库）" }));

    expect(await screen.findByText("名称必须小写开头")).toBeInTheDocument();
    expect(screen.getByText("生产环境必须使用 https")).toBeInTheDocument();

    const details = container.querySelectorAll<HTMLDetailsElement>(
      "details.vs-wizard__error-detail",
    );
    expect(details).toHaveLength(2);
    expect(details[0]?.open).toBe(true);
    expect(details[1]?.open).toBe(false);
  });

  it("CV-41：点错误路径跳到对应步骤", async () => {
    const user = userEvent.setup();
    renderPage(async () =>
      jsonResponse(
        okEnvelope({
          valid: false,
          errors: [
            {
              path: "/runtime/base_url",
              keyword: "R-07",
              message: "生产环境必须使用 https",
              code: 20006,
            },
          ],
        }),
      ),
    );

    await gotoConfirmStep(user);
    await user.click(screen.getByRole("button", { name: "校验（不落库）" }));

    const pathButton = await screen.findByRole("button", { name: "/runtime/base_url" });
    await user.click(pathButton);

    expect(screen.getByRole("heading", { name: "接入配置" })).toBeInTheDocument();
    expect(screen.getByLabelText("基础地址")).toBeInTheDocument();
  });

  it("CV-29：入向凭证明文只显示一次，关闭后从页面上消失", async () => {
    const user = userEvent.setup();
    renderPage(async () => jsonResponse(okEnvelope(registerPayload()), 201));

    await gotoConfirmStep(user);
    await user.click(screen.getByRole("button", { name: "提交注册" }));

    expect(await screen.findByText(PLAINTEXT_KEY)).toBeInTheDocument();
    expect(screen.getAllByText(/仅此一次/).length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: "我已保存，关闭" }));
    await waitFor(() => {
      expect(screen.queryByText(PLAINTEXT_KEY)).not.toBeInTheDocument();
    });
  });

  it("CV-30：注册失败路径不显示任何凭证", async () => {
    const user = userEvent.setup();
    renderPage(async () =>
      jsonResponse(failEnvelope(ERROR_CODES.INTERNAL_ERROR, "服务端内部错误"), 500),
    );

    await gotoConfirmStep(user);
    await user.click(screen.getByRole("button", { name: "提交注册" }));

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText(PLAINTEXT_KEY)).not.toBeInTheDocument();
    expect(screen.queryByText(/仅此一次/)).not.toBeInTheDocument();
  });

  it("VS-20：注册失败展示 trace_id", async () => {
    const user = userEvent.setup();
    renderPage(async () =>
      jsonResponse(failEnvelope(ERROR_CODES.INTERNAL_ERROR, "服务端内部错误"), 500),
    );

    await gotoConfirmStep(user);
    await user.click(screen.getByRole("button", { name: "提交注册" }));

    expect(await screen.findByText("tr_failed")).toBeInTheDocument();
  });

  it("CV-12：勾了危险能力就给出醒目提示", async () => {
    const user = userEvent.setup();
    renderPage(async () => jsonResponse(okEnvelope(null)));

    await user.click(screen.getByRole("button", { name: "2. 能力定义" }));
    await user.click(screen.getByLabelText("危险能力"));

    expect(screen.getByText("这是危险能力：调用方需要二次确认。")).toBeInTheDocument();
  });

  it("CV-48：下拉选项逐字取自契约闭集", async () => {
    renderPage(async () => jsonResponse(okEnvelope(null)));

    const schemaVersion = screen.getByLabelText<HTMLSelectElement>("Manifest 版本");
    expect(Array.from(schemaVersion.options).map((option) => option.value)).toEqual(["1.0", "1.1"]);

    const agentType = screen.getByLabelText<HTMLSelectElement>("智能体类型");
    expect(Array.from(agentType.options).map((option) => option.value)).toEqual([
      "llm_agent",
      "workflow_agent",
      "api_agent",
      "rpa_agent",
      "human_agent",
      "tool_agent",
    ]);

    await userEvent.setup().click(screen.getByRole("button", { name: "3. 接入配置" }));
    const protocol = screen.getByLabelText<HTMLSelectElement>("接入协议");
    expect(Array.from(protocol.options).map((option) => option.value)).toEqual([
      "http",
      "https",
      "grpc",
      "ws",
      "mq",
    ]);

    await userEvent.setup().click(screen.getByRole("button", { name: "4. 认证配置" }));
    const authType = screen.getByLabelText<HTMLSelectElement>("认证方式");
    expect(Array.from(authType.options).map((option) => option.value)).toEqual([
      "api_key",
      "oauth2",
      "mtls",
      "none",
    ]);
  });

  it("CV-06：留空的可选字段整个键不出现", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      record(calls, input, init);
      return jsonResponse(okEnvelope(registerPayload()), 201);
    });

    await gotoConfirmStep(user);
    await user.click(screen.getByRole("button", { name: "提交注册" }));

    await waitFor(() => {
      expect(calls.some((call) => call.url.includes("/agents/register"))).toBe(true);
    });

    const call = calls.find((entry) => entry.url.includes("/agents/register"));
    const manifest = (call?.body as Record<string, unknown>).manifest as Record<string, unknown>;
    // 可选的块：填了才出现。
    expect(manifest).not.toHaveProperty("lifecycle");
    expect(manifest).not.toHaveProperty("dependencies");
    // 必填的块：一个都不能少。
    expect(manifest).toHaveProperty("agent");
    expect(manifest).toHaveProperty("project");
    expect(manifest).toHaveProperty("runtime");
    expect(manifest).toHaveProperty("auth");
    expect(manifest).toHaveProperty("capabilities");
    expect(manifest).toHaveProperty("resources");
    expect(manifest).toHaveProperty("observability");
    expect(manifest).toHaveProperty("health");
  });

  it("CV-01：JSON 填错时不发请求（请求体组装不出来）", async () => {
    const user = userEvent.setup();
    const calls: RecordedCall[] = [];
    renderPage(async (input, init) => {
      record(calls, input, init);
      return jsonResponse(okEnvelope({ valid: true }));
    });

    await user.click(screen.getByRole("button", { name: "2. 能力定义" }));
    fireEvent.change(screen.getByLabelText("输入 Schema（JSON）"), { target: { value: "{" } });

    await gotoConfirmStep(user);
    await user.click(screen.getByRole("button", { name: "校验（不落库）" }));

    expect(await screen.findByText(/这一项填的不是合法的 JSON 对象/)).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it("CV-48：注册状态徽章取自契约闭集", async () => {
    const user = userEvent.setup();
    const { container } = renderPage(async () =>
      jsonResponse(okEnvelope({ ...registerPayload(), status: "registering" }), 201),
    );

    await gotoConfirmStep(user);
    await user.click(screen.getByRole("button", { name: "提交注册" }));

    expect(await screen.findByText("注册中")).toBeInTheDocument();
    expect(container.querySelector(".vs-badge--register-registering")).not.toBeNull();
  });

  it("幂等命中时给出「已注册」横幅", async () => {
    const user = userEvent.setup();
    renderPage(async () =>
      jsonResponse(okEnvelope({ ...registerPayload(), idempotent: true }), 200),
    );

    await gotoConfirmStep(user);
    await user.click(screen.getByRole("button", { name: "提交注册" }));

    expect(await screen.findByText("该 Manifest 已注册，返回既有资源。")).toBeInTheDocument();
  });
});

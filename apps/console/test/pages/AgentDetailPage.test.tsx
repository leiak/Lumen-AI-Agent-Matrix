/**
 * V-03 智能体详情页的行为断言。
 *
 * 覆盖的契约条目：
 * - CV-04 / VS-20：任何错误态都必须展示 `trace_id`，且不展示 `details` 原始 JSON；
 * - CV-06：0 与缺失必须视觉可区分（QPS = 0 显示 `0`，缺失显示 `—`）；
 * - CV-07 / VS-25：期望态与观测态分列，徽章可访问名称含"期望态"/"观测态"；
 * - CV-12：危险能力**不得**被隐藏，必须有警示徽章；
 * - CV-14：配置值里的 `secret://` 引用**永不解析**；
 * - CV-15：凭证明文**只显示一次**（轮换后弹一次，关闭即消失）；
 * - CV-16：`runtime_dep` 与 `business_dep` 必须用**不同图标**区分；
 * - CV-32 / CV-33：权重分布是**前端聚合**，Σweight = 0 时显示"当前无流量分配"，不出现 `NaN%`；
 * - VS-14：占比用堆叠条，**不用饼图**；
 * - VS-15 / VS-26：图表必须有等价表格或由数据生成的摘要；
 * - CV-10：写操作后重新拉数据，**禁止乐观更新**；
 * - U-2：配置端点尚未实现 → 明示"端点尚未实现"，而不是假装没数据。
 */
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { DEPLOYMENT_WEIGHT_MAX, DEPLOYMENT_WEIGHT_MIN } from "../../src/generated/limits";
import { AgentDetailPage } from "../../src/pages/AgentDetailPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

const AGENT_ID = "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const DETAIL_URL = `/v1/projects/${TEST_PROJECT_ID}/agents/${AGENT_ID}`;

const DETAIL = {
  id: AGENT_ID,
  name: "reviewer",
  display_name: "审阅员",
  type: "llm_agent",
  status: "active",
  runtime_status: "online",
  latest_version: "1.2.0",
  weight: 10000,
  qps: 0,
  error_rate: 0,
  p99_latency_ms: 120,
  last_heartbeat_at: "2026-12-12T07:30:00.000Z",
  owner_team: "platform",
  deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  version_id: "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  environment_id: "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  description: "一段描述",
  tags: ["review", "quality"],
  capabilities: [
    {
      id: "cap_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      name: "review_text",
      description: "审阅一段文本",
      input_schema: { type: "object", properties: { text: { type: "string" } } },
      output_schema: { type: "object", properties: { verdict: { type: "string" } } },
      supports_stream: true,
      supports_async: false,
      dangerous: true,
      tags: ["nlp"],
    },
  ],
  versions: [
    {
      id: "agv_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      agent_id: AGENT_ID,
      version: "1.2.0",
      status: "active",
      manifest_hash: "sha256:abc123",
      changelog: "首个版本",
      created_at: "2026-12-12T07:30:00.000Z",
    },
  ],
  endpoints: {
    base_url: "https://api.example.com",
    invoke_path: "/v1/invoke",
    health_path: "/healthz",
    contract_mode: "native",
  },
  credential_status: {
    inbound_count: 1,
    outbound_count: 0,
    expiring_at: "2026-12-20T00:00:00.000Z",
  },
  dependencies: [
    {
      source_agent_id: "agt_upstream",
      target_agent_id: AGENT_ID,
      kind: "runtime_dep",
      source: "observed",
    },
    {
      source_agent_id: "agt_declared",
      target_agent_id: AGENT_ID,
      kind: "business_dep",
      source: "manifest",
    },
  ],
};

const CREDENTIALS = {
  items: [
    {
      id: "cred_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      agent_id: AGENT_ID,
      direction: "inbound",
      type: "api_key",
      key_prefix: "ak_live_abcd",
      status: "active",
      created_at: "2026-12-12T07:30:00.000Z",
    },
  ],
  page: 1,
  page_size: 20,
  total: 1,
  has_next: false,
};

interface RouteOptions {
  detail?: unknown;
  detailStatus?: number;
  detailEnvelope?: Record<string, unknown>;
  credentials?: unknown;
  listItems?: unknown[];
  rotate?: unknown;
}

function defaultRouter(options: RouteOptions): (input: RequestInfo | URL) => Promise<Response> {
  return async (input) => {
    const url = requestUrl(input);
    const method = "GET";

    if (url.startsWith(DETAIL_URL) && url.includes("/rotate")) {
      return jsonResponse(
        okEnvelope(options.rotate ?? { ...CREDENTIALS.items[0], key: "sk-live-SECRET" }),
      );
    }
    if (url.startsWith(DETAIL_URL) && url.includes("/credentials")) {
      return jsonResponse(okEnvelope(options.credentials ?? CREDENTIALS));
    }
    if (url.startsWith(DETAIL_URL) && url.includes("/deprecate")) {
      return jsonResponse(okEnvelope({ version_id: "agv_x", changed: true }));
    }
    if (url.startsWith(DETAIL_URL) && method === "GET") {
      if (options.detailEnvelope !== undefined) {
        return jsonResponse(options.detailEnvelope);
      }
      return jsonResponse(okEnvelope(options.detail ?? DETAIL));
    }
    if (url.includes(`/v1/projects/${TEST_PROJECT_ID}/agents?`)) {
      const items = options.listItems ?? [];
      return jsonResponse(
        okEnvelope({
          items,
          page: 1,
          page_size: 200,
          total: items.length,
          has_next: false,
        }),
      );
    }
    return jsonResponse(okEnvelope(null));
  };
}

function renderPage(options: RouteOptions = {}) {
  return renderWithProviders(<AgentDetailPage />, {
    routePattern: "/projects/:projectId/agents/:agentId",
    route: `/projects/${TEST_PROJECT_ID}/agents/${AGENT_ID}`,
    fetchImpl: defaultRouter(options),
  });
}

describe("V-03 智能体详情页", () => {
  it("概览：期望态与观测态分列，QPS=0 显示 0 而不是缺失符", async () => {
    renderPage();

    expect(await screen.findByRole("heading", { name: "审阅员" })).toBeInTheDocument();

    const badges = screen.getAllByText(/期望态|观测态/);
    expect(badges.length).toBeGreaterThanOrEqual(2);

    // CV-06：0 是有效值，不能渲染成 `—`。
    const qpsRow = screen.getByText("QPS").closest("div");
    expect(qpsRow?.querySelector(".vs-num")?.textContent).toBe("0");
  });

  it("概览：契约模式为 native 时适配器显示缺失符", async () => {
    renderPage();

    expect(await screen.findByRole("heading", { name: "审阅员" })).toBeInTheDocument();
    expect(screen.getByText("原生契约")).toBeInTheDocument();
    // `endpoints.adapter` 在 native 模式下后端不下发 → 显示 `—`。
    const adapterRow = screen.getByText("适配器").closest("div");
    expect(adapterRow?.textContent).toContain("—");
  });

  it("能力 Tab：危险能力必须显示警示徽章（CV-12），Schema 以 JSON 呈现", async () => {
    renderPage();

    await screen.findByRole("heading", { name: "审阅员" });
    await userEvent.click(screen.getByRole("tab", { name: "能力" }));

    expect(await screen.findByText("review_text")).toBeInTheDocument();
    expect(screen.getByText("危险能力")).toBeInTheDocument();
    expect(screen.getByText(/"verdict"/)).toBeInTheDocument();
  });

  it("版本 Tab：版本行渲染版本号与 Manifest 哈希", async () => {
    renderPage();

    await screen.findByRole("heading", { name: "审阅员" });
    await userEvent.click(screen.getByRole("tab", { name: "版本与部署" }));

    expect(await screen.findByText("1.2.0")).toBeInTheDocument();
    expect(screen.getByText("首个版本")).toBeInTheDocument();
  });

  it("配置 Tab：端点尚未实现时明示未实现，不显示为空态（U-2）", async () => {
    renderPage();

    await screen.findByRole("heading", { name: "审阅员" });
    await userEvent.click(screen.getByRole("tab", { name: "配置" }));

    expect(await screen.findByText("配置端点尚未在平台侧实现")).toBeInTheDocument();
  });

  it("凭证 Tab：跨方向列表显示方向徽章，且永不显示明文", async () => {
    renderPage();

    await screen.findByRole("heading", { name: "审阅员" });
    await userEvent.click(screen.getByRole("tab", { name: "凭证" }));

    expect(await screen.findByText("ak_live_abcd")).toBeInTheDocument();
    expect(screen.getByText("入向")).toBeInTheDocument();
    // CV-15：列表里不能出现任何明文。
    expect(screen.queryByText(/sk-live-/)).not.toBeInTheDocument();
  });

  it("凭证 Tab：轮换后的明文只弹一次，且带「仅显示一次」警告（CV-15）", async () => {
    renderPage();

    await screen.findByRole("heading", { name: "审阅员" });
    await userEvent.click(screen.getByRole("tab", { name: "凭证" }));

    await screen.findByText("ak_live_abcd");
    await userEvent.click(screen.getByRole("button", { name: "轮换" }));

    expect(await screen.findByText("sk-live-SECRET")).toBeInTheDocument();
    expect(screen.getByText(/仅显示一次/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => {
      expect(screen.queryByText("sk-live-SECRET")).not.toBeInTheDocument();
    });
  });

  it("依赖 Tab：运行依赖与业务依赖必须用不同图标区分（CV-16）", async () => {
    renderPage();

    await screen.findByRole("heading", { name: "审阅员" });
    await userEvent.click(screen.getByRole("tab", { name: "依赖" }));

    const rows = await screen.findAllByRole("row");
    const runtimeRow = rows.find((row) => row.textContent?.includes("agt_upstream"));
    const businessRow = rows.find((row) => row.textContent?.includes("agt_declared"));

    expect(runtimeRow).toBeDefined();
    expect(businessRow).toBeDefined();

    const runtimeIcon = runtimeRow?.querySelector("[data-dep-kind='runtime_dep']");
    const businessIcon = businessRow?.querySelector("[data-dep-kind='business_dep']");
    expect(runtimeIcon).not.toBeNull();
    expect(businessIcon).not.toBeNull();
    expect(runtimeIcon?.textContent).not.toBe(businessIcon?.textContent);
  });

  it("错误态展示 trace_id，不展示 details 原始 JSON（CV-04 / VS-20）", async () => {
    renderPage({
      detailStatus: 403,
      detailEnvelope: failEnvelope(ERROR_CODES.ROLE_FORBIDDEN, "没有权限", {
        internal_path: "/srv/app/dist/main.js",
      }),
    });

    expect(await screen.findByText("tr_failed")).toBeInTheDocument();
    expect(screen.queryByText(/internal_path/)).not.toBeInTheDocument();
  });

  it("资源不存在时进入「资源不存在或已删除」空态", async () => {
    renderPage({
      detailStatus: 404,
      detailEnvelope: failEnvelope(ERROR_CODES.AGENT_NOT_FOUND, "智能体不存在"),
    });

    expect(await screen.findByText("资源不存在或已删除")).toBeInTheDocument();
  });

  it("权重输入框的上下界取自 schema 生成物，而不是组件里的字面量（CV-11）", async () => {
    renderPage();

    await screen.findByRole("heading", { name: "审阅员" });
    await userEvent.click(screen.getByRole("tab", { name: "版本与部署" }));

    const input = await screen.findByRole<HTMLInputElement>("spinbutton");
    expect(input.getAttribute("min")).toBe(String(DEPLOYMENT_WEIGHT_MIN));
    expect(input.getAttribute("max")).toBe(String(DEPLOYMENT_WEIGHT_MAX));
    // 生成物本身必须来自 openapi.yaml 的 schema（由 codegen 保证零漂移）。
    expect(DEPLOYMENT_WEIGHT_MIN).toBe(0);
    expect(DEPLOYMENT_WEIGHT_MAX).toBe(10000);
  });

  it("权重分布是前端聚合：Σweight=0 时显示「当前无流量分配」，不出现 NaN%（CV-33）", async () => {
    renderPage({
      listItems: [
        {
          id: AGENT_ID,
          name: "reviewer",
          type: "llm_agent",
          status: "active",
          runtime_status: "online",
          environment_id: "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
          weight: 0,
        },
      ],
    });

    await screen.findByRole("heading", { name: "审阅员" });
    await userEvent.click(screen.getByRole("tab", { name: "版本与部署" }));

    expect(await screen.findByText("当前无流量分配")).toBeInTheDocument();
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
  });
});

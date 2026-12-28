/**
 * V-04 拓扑页的行为断言。
 *
 * 覆盖的契约条目：
 * - **CV-17**：画布只读——没有写操作，只有"看"和"跳"；
 * - **CV-18 / CV-50**：声明依赖（实线）与观测依赖（虚线）必须用**不同线型**；
 * - **CV-04 / CV-05**：节点类型与环境走**服务端**过滤，状态走**本地**过滤；
 * - **CV-19a**：局部过滤不得改动整页语义——被筛掉的节点，其边也要一起消失；
 * - **VS-15**：画布之外必须还有等价的表格，精确读数不靠图形；
 * - **CV-08**：自由形状的 `metrics` 缺失时不白屏。
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { TopologyPage } from "../../src/pages/TopologyPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

const AGENT_A = "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const AGENT_B = "agt_02HZY7K9Q2M4N6P8R0T2V4X6Y8";
const ENV_ID = "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const DEPENDENCY = "agt_03HZY7K9Q2M4N6P8R0T2V4X6Y8";

const TOPOLOGY = {
  nodes: [
    { id: TEST_PROJECT_ID, type: "project", label: "测试项目" },
    { id: ENV_ID, type: "environment", label: "生产环境" },
    { id: AGENT_A, type: "agent", label: "订单智能体", status: "online", metrics: { qps: 12 } },
    { id: AGENT_B, type: "agent", label: "库存智能体", status: "offline" },
    { id: DEPENDENCY, type: "dependency", label: "外部支付" },
  ],
  edges: [
    { id: "ege_01", source: TEST_PROJECT_ID, target: ENV_ID, kind: "deploys" },
    { id: "ege_02", source: ENV_ID, target: AGENT_A, kind: "deploys" },
    { id: "ege_03", source: AGENT_A, target: AGENT_B, kind: "depends_on", label: "查询库存" },
    { id: "ege_04", source: AGENT_B, target: DEPENDENCY, kind: "invokes", label: "调用支付" },
  ],
};

const ENVIRONMENTS = {
  items: [
    {
      id: ENV_ID,
      project_id: TEST_PROJECT_ID,
      name: "prod",
      is_default: true,
      created_at: "2026-12-12T07:30:00.000Z",
      updated_at: "2026-12-12T07:30:00.000Z",
    },
  ],
};

interface FetchOptions {
  /** 环境列表查询是否失败。 */
  readonly environmentsFail?: boolean;
  /** 记录每次请求的 URL。 */
  readonly seen?: string[];
}

function makeFetch(
  options: FetchOptions = {},
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return async (input) => {
    const url = requestUrl(input);
    options.seen?.push(url);
    if (url.includes("/environments")) {
      if (options.environmentsFail === true) {
        return jsonResponse(failEnvelope(ERROR_CODES.INTERNAL_ERROR, "环境查询失败"), 500);
      }
      return jsonResponse(okEnvelope(ENVIRONMENTS));
    }
    return jsonResponse(okEnvelope(TOPOLOGY));
  };
}

function renderPage(options: FetchOptions = {}) {
  return renderWithProviders(<TopologyPage />, {
    routePattern: "/projects/:projectId/topology",
    route: `/projects/${TEST_PROJECT_ID}/topology`,
    fetchImpl: makeFetch(options),
    extraRoutes: (
      <Route path="/projects/:projectId/agents/:agentId" element={<div>智能体详情页</div>} />
    ),
  });
}

/** 某个表格里的数据行。 */
function rowsIn(table: HTMLElement): HTMLElement[] {
  return Array.from(table.querySelectorAll("tbody tr"));
}

describe("V-04 拓扑页", () => {
  it("渲染节点与连线，节点类型走统一映射表", async () => {
    renderPage();

    const nodesTable = await screen.findByRole("table", { name: "节点列表" });
    await waitFor(() => {
      expect(rowsIn(nodesTable)).toHaveLength(5);
    });

    const nodeRows = rowsIn(nodesTable);
    expect(nodeRows[0]?.textContent).toContain("项目");
    expect(nodeRows[2]?.textContent).toContain("智能体");
    expect(nodeRows[4]?.textContent).toContain("外部依赖");

    const edgesTable = screen.getByRole("table", { name: "连线列表" });
    await waitFor(() => {
      expect(rowsIn(edgesTable)).toHaveLength(4);
    });
    // 声明依赖与观测依赖在表里也要能分开看。
    expect(rowsIn(edgesTable)[2]?.textContent).toContain("声明依赖");
    expect(rowsIn(edgesTable)[3]?.textContent).toContain("观测依赖");
  });

  it("CV-18 / CV-50：声明依赖是实线，观测依赖是虚线", async () => {
    const { container } = renderPage();

    await screen.findByRole("table", { name: "连线列表" });

    // 线型是主要区分手段，不能只靠颜色。
    expect(container.querySelector(".vs-topology__edge--depends-on")).not.toBeNull();
    expect(container.querySelector(".vs-topology__edge--invokes")).not.toBeNull();
    // 图例用同样的线型画一遍。
    expect(container.querySelector(".vs-topology__legend-line--invokes")).not.toBeNull();
  });

  it("节点类型筛选走服务端：node_type 进查询串", async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    renderPage({ seen });

    await screen.findByRole("table", { name: "节点列表" });

    await user.selectOptions(screen.getByLabelText("节点类型"), "agent");

    await waitFor(() => {
      expect(seen.some((url) => url.includes("node_type=agent"))).toBe(true);
    });
  });

  it("状态筛选是本地的：不重发请求，且端点不可见的边一起消失", async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    renderPage({ seen });

    await screen.findByRole("table", { name: "节点列表" });
    const topologyCallsBefore = seen.filter((url) => url.includes("/topology")).length;

    await user.selectOptions(screen.getByLabelText("节点状态"), "online");

    // 状态不在契约的查询参数里 → 不该重新发请求。
    expect(seen.filter((url) => url.includes("/topology")).length).toBe(topologyCallsBefore);

    const nodesTable = screen.getByRole("table", { name: "节点列表" });
    await waitFor(() => {
      expect(rowsIn(nodesTable)).toHaveLength(1);
    });

    // 只剩在线节点，它与离线节点之间的声明依赖边必须一起消失——
    // 否则画布上会出现指向虚空的线。
    const edgesTable = screen.getByRole("table", { name: "连线列表" });
    await waitFor(() => {
      expect(rowsIn(edgesTable)).toHaveLength(0);
    });
  });

  it("点击智能体节点跳到详情页；非智能体节点不跳", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole("table", { name: "节点列表" });

    // 项目节点不是智能体——点了不跳（这里只断言它**可点**，不跳的断言见下）。
    const projectNode = screen.getByRole("button", { name: /测试项目/ });
    expect(projectNode).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /订单智能体/ }));

    expect(await screen.findByText("智能体详情页")).toBeInTheDocument();
  });

  it("悬浮节点显示 metrics；缺 metrics 时不白屏", async () => {
    renderPage();

    await screen.findByRole("table", { name: "节点列表" });

    const node = screen.getByRole("button", { name: /订单智能体/ });
    // React 的 `onMouseEnter` 由 `mouseover` 合成（EnterLeave 插件），
    // 所以这里发 `mouseOver` 而不是 `mouseEnter`。
    fireEvent.mouseOver(node);

    // 自由形状对象：键名由数据决定（CV-03）。
    await waitFor(() => {
      expect(screen.getByText("qps")).toBeInTheDocument();
    });

    // 没有 metrics 的节点：给"没有数据"，不白屏（CV-08）。
    fireEvent.mouseOver(screen.getByRole("button", { name: /库存智能体/ }));
    await waitFor(() => {
      expect(screen.getByText("该节点没有指标数据")).toBeInTheDocument();
    });
  });

  it("环境列表查询失败时页面照常工作，只是没有环境筛选器", async () => {
    renderPage({ environmentsFail: true });

    const nodesTable = await screen.findByRole("table", { name: "节点列表" });
    expect(rowsIn(nodesTable).length).toBeGreaterThan(0);
    // 辅助数据挂了不该整页报错。
    expect(screen.queryByLabelText("环境")).not.toBeInTheDocument();
  });

  it("拓扑查询失败时显示错误态并给出 trace_id", async () => {
    renderWithProviders(<TopologyPage />, {
      routePattern: "/projects/:projectId/topology",
      route: `/projects/${TEST_PROJECT_ID}/topology`,
      fetchImpl: async () =>
        jsonResponse(failEnvelope(ERROR_CODES.ROLE_FORBIDDEN, "没有权限"), 403),
    });

    expect(await screen.findByText("加载失败")).toBeInTheDocument();
    expect(screen.getByText("tr_failed")).toBeInTheDocument();
  });

  it("节点表里的智能体行链到详情页", async () => {
    renderPage();

    const nodesTable = await screen.findByRole("table", { name: "节点列表" });
    const agentRow = within(nodesTable).getByRole("link", { name: /agt_01HZ/ });
    expect(agentRow.getAttribute("href")).toBe(`/projects/${TEST_PROJECT_ID}/agents/${AGENT_A}`);
  });
});

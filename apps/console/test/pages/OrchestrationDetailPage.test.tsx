/**
 * V-09b 编排详情 / 校验 / 提交执行 / 执行记录的行为断言。
 *
 * 覆盖的契约条目：
 * - **CV-27**：平台**不是**执行引擎。`data.status` 是 Temporal 执行态的**镜像**，
 *   所以执行记录**只读**——页面上没有「重试执行」入口；
 * - **CV-28**：`node_states[]` 必须**逐条兜底**——缺 `node_id` 的节点显示「未知节点」，
 *   且**绝不能**因为一条异常就丢掉整个数组；
 * - **CV-10**：提交执行**不乐观更新**——等服务端确认后再重新拉执行记录；
 * - **CV-41**：校验不通过时**逐条**列出错误；
 * - **CV-01**：前端不做状态门禁，禁用/归档的编排提交失败由服务端说了算。
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { OrchestrationDetailPage } from "../../src/pages/OrchestrationDetailPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  TEST_PROJECT_ID,
} from "../utils";

const ORCHESTRATION_ID = "orc_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const EXECUTION_ID = "exe_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

const ORCHESTRATION = {
  id: ORCHESTRATION_ID,
  project_id: TEST_PROJECT_ID,
  environment_id: "env_prod",
  name: "订单履约编排",
  version: "1.2.0",
  status: "active",
  dsl: {
    schema_version: "1.0",
    nodes: [{ id: "n1" }, { id: "n2" }],
    edges: [{ from: "n1", to: "n2" }],
  },
  created_at: "2026-12-12T07:30:00.000Z",
  updated_at: "2026-12-13T09:00:00.000Z",
};

/** 一条执行记录：`node_states` 里**故意**放一条缺 `node_id` 的记录（CV-28）。 */
const EXECUTION = {
  id: EXECUTION_ID,
  orchestration_id: ORCHESTRATION_ID,
  temporal_run_id: "tr_9f2c",
  status: "running",
  trace_id: "tr_9f2c",
  inputs: { order_id: "ord_1" },
  outputs: {},
  started_at: "2026-12-20T01:00:00.000Z",
  node_states: [
    {
      node_id: "n1",
      status: "succeeded",
      started_at: "2026-12-20T01:00:01.000Z",
      finished_at: "2026-12-20T01:00:02.000Z",
    },
    { status: "pending" },
  ],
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

/** 去掉 query 的路径（分页参数挂在 query 上）。 */
function pathOf(url: string): string {
  return url.split("?")[0] ?? url;
}

interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

function renderPage(
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  return renderWithProviders(<OrchestrationDetailPage />, {
    routePattern: "/projects/:projectId/orchestrations/:orchestrationId",
    route: `/projects/${TEST_PROJECT_ID}/orchestrations/${ORCHESTRATION_ID}`,
    fetchImpl,
  });
}

/** 默认的 fetch：按 URL 分派到详情 / 执行列表 / 校验 / 提交。 */
function defaultFetch(
  recorded: Recorded[],
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const method = init?.method ?? "GET";
    const url = requestUrl(input);
    recorded.push({
      method,
      url,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    // 分页参数会挂在 query 上，所以按**路径**判定端点。
    const path = pathOf(url);
    if (path.endsWith("/validate")) {
      return jsonResponse(okEnvelope({ valid: true }));
    }
    if (path.endsWith("/run")) {
      return jsonResponse(
        okEnvelope({
          workflow_id: "wf_1",
          run_id: "run_1",
          execution_id: EXECUTION_ID,
        }),
        202,
      );
    }
    if (path.endsWith("/executions")) {
      return jsonResponse(okEnvelope(listPayload([EXECUTION])));
    }
    return jsonResponse(okEnvelope(ORCHESTRATION));
  };
}

describe("V-09b 编排详情页", () => {
  it("渲染基本信息（ID / 名称 / 版本 / 状态 / 环境 / 项目）", async () => {
    renderPage(defaultFetch([]));

    expect(await screen.findByRole("heading", { name: "订单履约编排" })).toBeInTheDocument();
    expect(screen.getByText("基本信息")).toBeInTheDocument();
    expect(screen.getByText("已启用")).toBeInTheDocument();
    expect(screen.getByText("env_prod")).toBeInTheDocument();
    expect(screen.getAllByText(TEST_PROJECT_ID).length).toBeGreaterThan(0);
  });

  it("执行记录表渲染 12 个文档列", async () => {
    const { container } = renderPage(defaultFetch([]));

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr").length).toBeGreaterThan(0);
    });

    const headers = Array.from(container.querySelectorAll("thead th")).map(
      (cell) => cell.textContent,
    );
    expect(headers).toEqual([
      "执行 ID",
      "编排",
      "引擎运行 ID",
      "状态",
      "追踪 ID",
      "输入",
      "输出",
      "错误码",
      "错误信息",
      "节点状态",
      "开始时间",
      "结束时间",
    ]);
  });

  it("CV-27：执行记录只读——没有任何写操作按钮", async () => {
    const { container } = renderPage(defaultFetch([]));

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr").length).toBeGreaterThan(0);
    });

    // 页面上没有「重试执行」这类入口（正常态下也没有任何「重试」按钮）。
    expect(screen.queryByRole("button", { name: /重试/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /重试执行|重新执行|再执行/ })).toBeNull();
    // 执行记录的行里**没有写操作按钮**（只有只读的展开块）。
    const executionRows = container.querySelectorAll("tbody tr");
    for (const row of executionRows) {
      expect(
        within(row as HTMLElement).queryAllByRole("button", { name: /重试|停止|取消|提交/ }),
      ).toHaveLength(0);
    }
    // 镜像语义写进了说明文案。
    expect(screen.getByText(/不是平台的权威状态/)).toBeInTheDocument();
  });

  it("CV-27：执行状态徽章与编排自身的期望态徽章不是同一套", async () => {
    const { container } = renderPage(defaultFetch([]));

    await waitFor(() => {
      expect(container.querySelector(".vs-badge--orchestration-execution-running")).not.toBeNull();
    });

    // 期望态是 `vs-badge--orchestration-active`。
    expect(container.querySelector(".vs-badge--orchestration-active")).not.toBeNull();
    // 镜像态是**另一套** class，不复用期望态的 class 名。
    expect(container.querySelector(".vs-badge--orchestration-running")).toBeNull();
  });

  it("CV-28：缺 node_id 的节点显示「未知节点」，且不丢掉整个数组", async () => {
    const { container } = renderPage(defaultFetch([]));

    await waitFor(() => {
      expect(screen.getByText("未知节点")).toBeInTheDocument();
    });

    // 两个节点**都**在：一个正常的、一个未知的。
    const items = container.querySelectorAll(".vs-orchestration__node-states li");
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("n1");
    expect(items[1]?.textContent).toContain("未知节点");
    // 缺 node_id 的那条仍然显示它自己的状态（pending）。
    expect(items[1]?.textContent).toContain("待执行");
  });

  it("CV-28：node_states 整体缺失时显示 —，不报错", async () => {
    const { container } = renderPage(async (input, init) => {
      const path = pathOf(requestUrl(input));
      if (path.endsWith("/executions")) {
        return jsonResponse(
          okEnvelope(
            listPayload([
              {
                id: EXECUTION_ID,
                orchestration_id: ORCHESTRATION_ID,
                status: "completed",
                started_at: "2026-12-20T01:00:00.000Z",
              },
            ]),
          ),
        );
      }
      return defaultFetch([])(input, init);
    });

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr").length).toBeGreaterThan(0);
    });

    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("校验 DSL：不通过时逐条列出错误", async () => {
    const user = userEvent.setup();
    renderPage(async (input, init) => {
      const path = pathOf(requestUrl(input));
      if (path.endsWith("/validate")) {
        return jsonResponse(
          okEnvelope({
            valid: false,
            errors: [
              { rule_id: "R-01", node_id: "n1", message: "节点缺少出口" },
              { rule_id: "R-07", message: "边引用了不存在的节点" },
            ],
          }),
        );
      }
      return defaultFetch([])(input, init);
    });

    await user.click(await screen.findByRole("button", { name: "校验 DSL" }));

    expect(await screen.findByText("校验未通过：")).toBeInTheDocument();
    // 两条错误**逐条**列出，而不是合并成一句话。
    expect(screen.getByText("节点缺少出口")).toBeInTheDocument();
    expect(screen.getByText("边引用了不存在的节点")).toBeInTheDocument();
    expect(screen.getByText("R-01")).toBeInTheDocument();
    expect(screen.getByText("R-07")).toBeInTheDocument();
  });

  it("校验 DSL：通过时给出明确的结论", async () => {
    const user = userEvent.setup();
    renderPage(defaultFetch([]));

    await user.click(await screen.findByRole("button", { name: "校验 DSL" }));

    expect(await screen.findByText("校验通过：DSL 合法。")).toBeInTheDocument();
  });

  it("校验是纯只读：不带请求体", async () => {
    const user = userEvent.setup();
    const recorded: Recorded[] = [];
    renderPage(defaultFetch(recorded));

    await user.click(await screen.findByRole("button", { name: "校验 DSL" }));

    await waitFor(() => {
      expect(recorded.some((item) => item.url.endsWith("/validate"))).toBe(true);
    });
    const validate = recorded.find((item) => item.url.endsWith("/validate"));
    expect(validate?.method).toBe("POST");
    // 校验的是**已保存**的那份编排，所以不传 dsl。
    expect(validate?.body).toBeUndefined();
  });

  it("提交执行：展示 workflow_id / run_id / execution_id", async () => {
    const user = userEvent.setup();
    renderPage(defaultFetch([]));

    await user.click(await screen.findByRole("button", { name: "提交执行" }));

    expect(await screen.findByText("wf_1")).toBeInTheDocument();
    expect(screen.getByText("run_1")).toBeInTheDocument();
    expect(screen.getByText(EXECUTION_ID)).toBeInTheDocument();
    // 202 只代表"已提交"，文案必须说清楚结果去哪儿看。
    expect(screen.getByText(/已提交到编排引擎/)).toBeInTheDocument();
  });

  it("提交执行：带幂等键时请求体只含 idempotency_key", async () => {
    const user = userEvent.setup();
    const recorded: Recorded[] = [];
    renderPage(defaultFetch(recorded));

    await user.type(await screen.findByLabelText("幂等键"), "idem-1");
    await user.click(screen.getByRole("button", { name: "提交执行" }));

    await waitFor(() => {
      expect(recorded.some((item) => item.url.endsWith("/run"))).toBe(true);
    });
    const run = recorded.find((item) => item.url.endsWith("/run"));
    expect(run?.method).toBe("POST");
    expect(run?.body).toEqual({ idempotency_key: "idem-1" });
  });

  it("CV-10：提交执行后不乐观插入执行行，而是重新拉列表", async () => {
    const user = userEvent.setup();
    const recorded: Recorded[] = [];
    const { container } = renderPage(defaultFetch(recorded));

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr").length).toBe(1);
    });

    const executionsGetsBefore = recorded.filter(
      (item) => item.method === "GET" && pathOf(item.url).endsWith("/executions"),
    ).length;

    await user.click(screen.getByRole("button", { name: "提交执行" }));

    // 服务端确认成功后重新拉执行记录。
    await waitFor(() => {
      expect(
        recorded.filter((item) => item.method === "GET" && pathOf(item.url).endsWith("/executions"))
          .length,
      ).toBeGreaterThan(executionsGetsBefore);
    });

    // 表格行数由**服务端返回**决定（仍是 1 行）——没有乐观插入的第 2 行。
    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  });

  it("提交执行失败：展示服务端的消息与 trace_id", async () => {
    const user = userEvent.setup();
    renderPage(async (input, init) => {
      const path = pathOf(requestUrl(input));
      if (path.endsWith("/run")) {
        return jsonResponse(failEnvelope(ERROR_CODES.CONFLICT, "编排已停用，不能提交执行"), 409);
      }
      return defaultFetch([])(input, init);
    });

    await user.click(await screen.findByRole("button", { name: "提交执行" }));

    expect(await screen.findByText("编排已停用，不能提交执行")).toBeInTheDocument();
    expect(screen.getByText("tr_failed")).toBeInTheDocument();
  });
});

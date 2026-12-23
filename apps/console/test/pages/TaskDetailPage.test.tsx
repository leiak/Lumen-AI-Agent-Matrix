/**
 * V-06 异步任务页的行为断言。
 *
 * 覆盖的契约条目：
 * - **CV-22**：结果外置（`__ref`）渲染为"结果已外置"链接，**不**展示 `{"__ref": ...}` 原文。
 * - **CV-23**：任务页**不轮询**；优先 SSE，SSE 不可用时降级为 3 秒轮询并**标注**。
 * - **CV-06**：`0` 与缺失必须可区分（进度 `0` 显示 `0%`，缺失的错误码显示 `—`）。
 * - **CV-10**：取消是写操作，**不做乐观更新**——成功后重新拉取。
 * - **VS-05 / VS-17**：页面顶部有结论条且含判断。
 * - **VS-19 / VS-20**：404 → 空态；其它错误 → 页面级错误态且带 `trace_id`。
 * - **VS-21**：刷新时保留旧数据。
 * - **VS-27**：状态文案经统一映射表（`t.enum`）取，不在组件里散落拼 key。
 */
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { TaskDetailPage } from "../../src/pages/TaskDetailPage";
import {
  failEnvelope,
  jsonResponse,
  okEnvelope,
  renderWithProviders,
  requestUrl,
  sseResponse,
  TEST_PROJECT_ID,
} from "../utils";

const TASK_ID = "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

const RUNNING_TASK = {
  task_id: TASK_ID,
  status: "running",
  progress: 42,
  created_at: "2026-12-22T07:30:00.000Z",
  updated_at: "2026-12-22T07:31:00.000Z",
};

function renderPage(
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): ReturnType<typeof renderWithProviders> {
  return renderWithProviders(<TaskDetailPage />, {
    routePattern: "/projects/:projectId/tasks/:taskId",
    route: `/projects/${TEST_PROJECT_ID}/tasks/${TASK_ID}`,
    fetchImpl,
  });
}

/** 任务 GET 成功、SSE 不可用（404）的标准桩。 */
function taskOnlyFetch(
  task: Record<string, unknown> = RUNNING_TASK,
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return async (input) => {
    const url = requestUrl(input);
    if (url.includes("/events/stream")) {
      return jsonResponse(okEnvelope(null), 404);
    }
    return jsonResponse(okEnvelope(task));
  };
}

describe("V-06 异步任务页", () => {
  it("标题是任务 ID，旁边有复制按钮", async () => {
    renderPage(taskOnlyFetch());

    expect(await screen.findByRole("heading", { level: 1, name: TASK_ID })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制任务 ID" })).toBeInTheDocument();
  });

  it("VS-05：顶部有结论条且含判断", async () => {
    renderPage(taskOnlyFetch());

    // 结论条随数据一起出现——先等数据到位再断言。
    await screen.findByText("执行中");

    expect(screen.getByRole("status")).toHaveTextContent("需关注");
    expect(screen.getByRole("status")).toHaveTextContent("任务尚未结束");
  });

  it("VS-27：状态徽章走统一映射表，不显示原始枚举串", async () => {
    renderPage(taskOnlyFetch());

    expect(await screen.findByText("执行中")).toBeInTheDocument();
    expect(screen.queryByText("running")).not.toBeInTheDocument();
  });

  it("进度条在 running 时出现，数值来自响应", async () => {
    renderPage(taskOnlyFetch());

    const bar = await screen.findByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("42");
    expect(screen.getByText("42%")).toBeInTheDocument();
  });

  it("CV-06：进度为 0 显示 0%，不是 —", async () => {
    renderPage(taskOnlyFetch({ ...RUNNING_TASK, progress: 0 }));

    const bar = await screen.findByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("0");
    expect(screen.getByText("0%")).toBeInTheDocument();
    expect(screen.queryByText("—%")).not.toBeInTheDocument();
  });

  it("终态任务不画进度条（进度只在 running 时有意义）", async () => {
    renderPage(taskOnlyFetch({ ...RUNNING_TASK, status: "succeeded", progress: 100 }));

    await screen.findByText("已完成");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("CV-22：结果外置渲染为「结果已外置」链接，不显示 __ref 原文", async () => {
    renderPage(
      taskOnlyFetch({
        ...RUNNING_TASK,
        result: { __ref: "s3://agentvisor-tasks/tsk_1.json" },
      }),
    );

    const link = await screen.findByRole("link", { name: "结果已外置" });
    expect(link.getAttribute("href")).toBe("s3://agentvisor-tasks/tsk_1.json");
    expect(screen.queryByText(/__ref/)).not.toBeInTheDocument();
  });

  it("普通结果按 JSON 树渲染（自由形状）", async () => {
    renderPage(
      taskOnlyFetch({
        ...RUNNING_TASK,
        result: { answer: "ok", score: 0.75, nested: { depth: 1 } },
      }),
    );

    expect(await screen.findByText("answer")).toBeInTheDocument();
    expect(screen.getByText("ok")).toBeInTheDocument();
    expect(screen.getByText("0.75")).toBeInTheDocument();
    expect(screen.getByText("nested")).toBeInTheDocument();
    expect(screen.getByText("depth")).toBeInTheDocument();
  });

  it("CV-06：缺失的错误码与结束时间显示 —", async () => {
    renderPage(taskOnlyFetch());

    await screen.findByText("执行中");

    const rows = screen.getAllByText("—");
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("错误码")).toBeInTheDocument();
    expect(screen.getByText("结束时间")).toBeInTheDocument();
  });

  it("CV-06：错误码为 0 时显示 0，不是 —", async () => {
    renderPage(taskOnlyFetch({ ...RUNNING_TASK, status: "failed", error_code: 0 }));

    await screen.findByText("失败");
    const codeRow = screen.getByText("错误码").parentElement;
    expect(codeRow?.textContent).toContain("0");
    expect(codeRow?.textContent).not.toContain("—");
  });

  it("CV-23：SSE 不可用时标注降级，并按 3 秒轮询", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let taskGets = 0;
      const fetchImpl = async (input: RequestInfo | URL): Promise<Response> => {
        const url = requestUrl(input);
        if (url.includes("/events/stream")) {
          return jsonResponse(okEnvelope(null), 404);
        }
        taskGets += 1;
        return jsonResponse(okEnvelope(RUNNING_TASK));
      };

      renderPage(fetchImpl);

      expect(await screen.findByText("实时通道已断开，已降级为轮询")).toBeInTheDocument();

      const before = taskGets;
      await vi.advanceTimersByTimeAsync(3100);
      expect(taskGets).toBeGreaterThan(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("CV-23：SSE 可用时不出现降级标注", async () => {
    renderPage(async (input) => {
      const url = requestUrl(input);
      if (url.includes("/events/stream")) {
        return sseResponse([], { keepOpen: true });
      }
      return jsonResponse(okEnvelope(RUNNING_TASK));
    });

    await screen.findByRole("heading", { level: 1, name: TASK_ID });

    expect(screen.queryByText("实时通道已断开，已降级为轮询")).not.toBeInTheDocument();
  });

  it("404 → 空态，不是错误态", async () => {
    renderPage(async () =>
      jsonResponse(failEnvelope(ERROR_CODES.TASK_NOT_FOUND, "任务不存在"), 404),
    );

    expect(await screen.findByText("找不到这个任务")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("错误态展示 trace_id，不展示 details 原文（VS-20）", async () => {
    renderPage(async () =>
      jsonResponse(
        failEnvelope(ERROR_CODES.ROLE_FORBIDDEN, "没有权限", {
          internal_path: "/srv/app/dist/main.js",
        }),
        403,
      ),
    );

    expect(await screen.findByText("tr_failed")).toBeInTheDocument();
    expect(screen.queryByText(/internal_path/)).not.toBeInTheDocument();
  });

  it("VS-21：重新拉取时保留旧数据，不清空页面", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    const fetchImpl = async (input: RequestInfo | URL): Promise<Response> => {
      const url = requestUrl(input);
      if (url.includes("/events/stream")) {
        return jsonResponse(okEnvelope(null), 404);
      }
      if (first) {
        first = false;
        return jsonResponse(okEnvelope(RUNNING_TASK));
      }
      await gate;
      return jsonResponse(okEnvelope({ ...RUNNING_TASK, progress: 43 }));
    };

    const { queryClient } = renderPage(fetchImpl);

    await screen.findByText("42%");

    void queryClient.invalidateQueries({ queryKey: ["task", TASK_ID] });

    // 拉取悬而未决时，旧数据仍在页面上。
    await waitFor(() => {
      expect(screen.getByText("42%")).toBeInTheDocument();
    });

    release?.();
  });

  it("终态任务不显示取消按钮（服务端对终态取消返回 30011，按钮只会换来一个错误）", async () => {
    renderPage(taskOnlyFetch({ ...RUNNING_TASK, status: "succeeded", progress: 100 }));

    await screen.findByText("已完成");
    expect(screen.queryByRole("button", { name: "取消任务" })).not.toBeInTheDocument();
  });

  it("已取消的任务不显示取消按钮（重复取消是幂等成功，没有可做的事）", async () => {
    renderPage(taskOnlyFetch({ ...RUNNING_TASK, status: "canceled" }));

    // 结论条与状态徽章都渲染"已取消"——等它们都到位再断言。
    await screen.findAllByText("已取消");
    expect(screen.queryByRole("button", { name: "取消任务" })).not.toBeInTheDocument();
  });

  it("非终态任务显示取消按钮", async () => {
    renderPage(taskOnlyFetch());

    await screen.findByText("执行中");
    expect(screen.getByRole("button", { name: "取消任务" })).toBeInTheDocument();
  });

  it("CV-10：取消不做乐观更新——页面渲染的仍是重新拉取到的结果", async () => {
    const user = userEvent.setup();
    const calls: { method: string; url: string }[] = [];
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = requestUrl(input);
      calls.push({ method: init?.method ?? "GET", url });
      if (url.includes("/events/stream")) {
        return jsonResponse(okEnvelope(null), 404);
      }
      if (init?.method === "POST") {
        // 取消接口返回 canceled，但随后的 GET 仍返回 running。
        return jsonResponse(okEnvelope({ ...RUNNING_TASK, status: "canceled" }));
      }
      return jsonResponse(okEnvelope(RUNNING_TASK));
    };

    renderPage(fetchImpl);

    await screen.findByText("执行中");
    await user.click(screen.getByRole("button", { name: "取消任务" }));

    await waitFor(() => {
      expect(calls.some((call) => call.method === "POST")).toBe(true);
    });

    // 取消之后必须重新拉取（CV-10）。
    await waitFor(() => {
      const postIndex = calls.findIndex((call) => call.method === "POST");
      expect(calls.slice(postIndex).some((call) => call.method === "GET")).toBe(true);
    });

    // 页面显示的是服务端 GET 的 running，而不是取消接口返回的 canceled。
    expect(screen.getByText("执行中")).toBeInTheDocument();
    expect(screen.queryByText("已取消")).not.toBeInTheDocument();
  });
});

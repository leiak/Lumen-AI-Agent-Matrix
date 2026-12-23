/**
 * V-06 异步任务 API 层的行为断言。
 *
 * 覆盖的契约条目：
 * - **C-32 / AI-02**：`GET /v1/tasks/{task_id}` 与 `POST /v1/tasks/{task_id}/cancel`
 *   都是 **C 类路径**——路径里**不带** `project_id`，归属项目由服务端反查。
 *   前端自造 `/v1/projects/{id}/tasks/{task_id}` 只会拿到 404。
 */
import { describe, expect, it } from "vitest";

import { ApiClient } from "../../src/api/client";
import { cancelTask, getTask } from "../../src/api/tasks";
import { jsonResponse, okEnvelope, requestUrl } from "../utils";

const TASK_ID = "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

const TASK_BODY = {
  task_id: TASK_ID,
  status: "running",
  progress: 42,
  created_at: "2026-12-22T07:30:00.000Z",
  updated_at: "2026-12-22T07:31:00.000Z",
};

interface RecordedCall {
  readonly url: string;
  readonly method: string;
}

function makeClient(): { client: ApiClient; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const client = new ApiClient({
    getAccessToken: () => "test-token",
    fetchImpl: async (input, init) => {
      calls.push({ url: requestUrl(input), method: init?.method ?? "GET" });
      return jsonResponse(okEnvelope(TASK_BODY));
    },
  });
  return { client, calls };
}

describe("V-06 任务 API", () => {
  it("getTask 走 C 类路径 /v1/tasks/{task_id}，路径里不含 project_id", async () => {
    const { client, calls } = makeClient();

    const task = await getTask(client, TASK_ID);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`/v1/tasks/${TASK_ID}`);
    expect(calls[0]?.url).not.toContain("projects");
    expect(calls[0]?.method).toBe("GET");
    expect(task.task_id).toBe(TASK_ID);
  });

  it("cancelTask POST /v1/tasks/{task_id}/cancel，路径里同样不含 project_id", async () => {
    const { client, calls } = makeClient();

    await cancelTask(client, TASK_ID);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`/v1/tasks/${TASK_ID}/cancel`);
    expect(calls[0]?.url).not.toContain("projects");
    expect(calls[0]?.method).toBe("POST");
  });
});

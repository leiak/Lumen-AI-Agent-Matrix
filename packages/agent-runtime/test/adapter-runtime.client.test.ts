/**
 * 平台 → **适配器宿主**内部 RPC 客户端的测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/adapter-runtime.md` §2（端点）、§3（请求体）、§4（响应）、
 *     §5（认证）、§6（错误口径）、§6.1（流没能建立 vs 流内失败）、§7（超时）；
 *   - `docs/adr/0019-adapter-host-process-and-internal-rpc.md` §二（端点与认证）、
 *     §五（内部 RPC 与 Agent 契约的边界）。
 *
 * 用例编号：TC-ADAPTER-CLI-1 ~ TC-ADAPTER-CLI-8。
 *
 * ## 为什么这个文件测的是**客户端**而不是**宿主**
 *
 * 宿主侧的契约测试在 `apps/adapter-runtime/test/internal-rpc.contract.test.ts`
 * （它真的起一个 HTTP 端点）。这里测的是平台侧这一半：**同样的请求体形状**，
 * 平台发出去的和宿主收进去的必须一模一样；失败分类也必须对齐。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import type { AdaptedInvokeRequest } from "../src/application/adapted-agent-invoker";
import { AdapterRuntimeClient } from "../src/infrastructure/adapter-runtime.client";
import type {
  FetchInitLike,
  FetchLike,
  FetchResponseLike,
} from "../src/infrastructure/http-outbound-agent.client";
import type { ByteStreamLike } from "../src/infrastructure/sse";

/** 一次被记录下来的出站请求。 */
interface RecordedCall {
  readonly url: string;
  readonly init: FetchInitLike;
}

/** 一份合法的内部 RPC 请求（契约 §3 的形状）。 */
function validRequest(overrides: Partial<AdaptedInvokeRequest> = {}): AdaptedInvokeRequest {
  return {
    adapter: "openai-compatible",
    version: undefined,
    capability: "review",
    input: { text: "审阅这段代码" },
    options: { stream: false, async: false, timeout_ms: 30_000 },
    runtime: {
      protocol: "http",
      base_url: "http://agent.internal.example.com",
      invoke_path: "/v1/chat/completions",
      health_path: "/healthz",
      streaming: true,
      async_task: false,
      timeout_ms: 30_000,
    },
    adapter_config: undefined,
    credential: undefined,
    scope: {
      tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      environment: "dev",
      agent_name: "reviewer",
      agent_version: "1.0.0",
    },
    trace: {
      trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
      request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
      traceparent: undefined,
    },
    cancel_key: undefined,
    ...overrides,
  };
}

/** 构造一个文本响应。 */
function textResponse(status: number, body: string): FetchResponseLike {
  return {
    status,
    headers: { get: () => null },
    text: async () => body,
    body: null,
  };
}

/** 构造一个 SSE 字节流响应（按 `chunk` 分块吐出）。 */
function streamResponse(status: number, chunks: readonly string[]): FetchResponseLike {
  const encoder = new TextEncoder();
  let index = 0;
  const body: ByteStreamLike = {
    getReader: () => ({
      read: async () => {
        if (index >= chunks.length) {
          return { done: true };
        }
        const chunk = chunks[index];
        index += 1;
        return { done: false, value: encoder.encode(chunk) };
      },
      releaseLock: () => undefined,
    }),
  };
  return {
    status,
    headers: { get: () => null },
    text: async () => chunks.join(""),
    body,
  };
}

/** 成功的平台包络。 */
function successEnvelope(data: unknown): string {
  return JSON.stringify({
    code: ERROR_CODES.OK,
    message: "success",
    data,
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
    timestamp: "2026-12-25T10:00:00Z",
  });
}

describe("适配器宿主内部 RPC 客户端", () => {
  describe("TC-ADAPTER-CLI-1 端点与请求体", () => {
    it("同步调用打到 /internal/adapter-runtime/v1/invoke，请求体逐字等于契约 §3", async () => {
      const calls: RecordedCall[] = [];
      const fetchImpl: FetchLike = async (url, init) => {
        calls.push({ url, init });
        return textResponse(200, successEnvelope({ summary: "审阅通过" }));
      };
      const client = new AdapterRuntimeClient({
        baseUrl: "http://adapter-runtime:8080",
        internalToken: "internal-token",
        fetchImpl,
      });

      const request = validRequest();
      const response = await client.invoke(request);

      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe("http://adapter-runtime:8080/internal/adapter-runtime/v1/invoke");
      expect(calls[0]!.init.method).toBe("POST");
      expect(JSON.parse(calls[0]!.init.body ?? "")).toEqual({
        adapter: "openai-compatible",
        capability: "review",
        input: { text: "审阅这段代码" },
        options: { stream: false, async: false, timeout_ms: 30_000 },
        runtime: {
          protocol: "http",
          base_url: "http://agent.internal.example.com",
          invoke_path: "/v1/chat/completions",
          health_path: "/healthz",
          streaming: true,
          async_task: false,
          timeout_ms: 30_000,
        },
        scope: {
          tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
          project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
          environment: "dev",
          agent_name: "reviewer",
          agent_version: "1.0.0",
        },
        trace: {
          trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
          request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
        },
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toMatchObject({ data: { summary: "审阅通过" } });
    });

    it("流式调用打到 /internal/adapter-runtime/v1/invoke/stream，并带 Accept 头", async () => {
      const calls: RecordedCall[] = [];
      const fetchImpl: FetchLike = async (url, init) => {
        calls.push({ url, init });
        return streamResponse(200, []);
      };
      const client = new AdapterRuntimeClient({
        baseUrl: "http://adapter-runtime:8080",
        internalToken: "internal-token",
        fetchImpl,
      });

      const stream = await client.openStream(
        validRequest({ options: { stream: true, async: false, timeout_ms: 30_000 } }),
      );
      for await (const _event of stream) {
        void _event;
      }

      expect(calls[0]!.url).toBe(
        "http://adapter-runtime:8080/internal/adapter-runtime/v1/invoke/stream",
      );
      expect(calls[0]!.init.headers["Accept"]).toBe("text/event-stream");
    });
  });

  describe("TC-ADAPTER-CLI-2 认证与链路标识", () => {
    it("带内部令牌与平台链路标识头", async () => {
      const calls: RecordedCall[] = [];
      const fetchImpl: FetchLike = async (url, init) => {
        calls.push({ url, init });
        return textResponse(200, successEnvelope(null));
      };
      const client = new AdapterRuntimeClient({
        baseUrl: "http://adapter-runtime:8080",
        internalToken: "internal-token",
        fetchImpl,
      });

      await client.invoke(validRequest());

      expect(calls[0]!.init.headers["Authorization"]).toBe("Bearer internal-token");
      expect(calls[0]!.init.headers["X-Platform-Trace-Id"]).toBe("tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
      expect(calls[0]!.init.headers["X-Platform-Request-Id"]).toBe(
        "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
      );
      expect(calls[0]!.init.headers["Content-Type"]).toBe("application/json");
    });
  });

  describe("TC-ADAPTER-CLI-3 同步失败不抛错", () => {
    it("宿主返回非 2xx 时照样返回状态与包络，由应用层归一化", async () => {
      const fetchImpl: FetchLike = async () =>
        textResponse(
          400,
          JSON.stringify({
            code: ERROR_CODES.INVALID_PARAM,
            message: "参数不合法",
            data: null,
          }),
        );
      const client = new AdapterRuntimeClient({
        baseUrl: "http://adapter-runtime:8080",
        internalToken: "internal-token",
        fetchImpl,
      });

      const response = await client.invoke(validRequest());

      expect(response.status).toBe(400);
      expect(JSON.parse(response.body)).toMatchObject({ code: ERROR_CODES.INVALID_PARAM });
    });
  });

  describe("TC-ADAPTER-CLI-4 流没能建立时抛错", () => {
    it("宿主包络里的码原样带出（能力开关关闭不被说成依赖不可用）", async () => {
      const fetchImpl: FetchLike = async () =>
        textResponse(
          400,
          JSON.stringify({
            code: ERROR_CODES.CONTRACT_MODE_UNSUPPORTED,
            message: "能力开关关闭",
            data: null,
          }),
        );
      const client = new AdapterRuntimeClient({
        baseUrl: "http://adapter-runtime:8080",
        internalToken: "internal-token",
        fetchImpl,
      });

      const error = await client
        .openStream(validRequest({ options: { stream: true, async: false, timeout_ms: 30_000 } }))
        .then(
          () => null,
          (reason: unknown) => reason,
        );

      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).code).toBe(ERROR_CODES.CONTRACT_MODE_UNSUPPORTED);
      expect((error as PlatformError).details).toMatchObject({ upstream_status: 400 });
    });

    it("宿主返回非包络时归为依赖不可用", async () => {
      const fetchImpl: FetchLike = async () => textResponse(502, "<html>bad gateway</html>");
      const client = new AdapterRuntimeClient({
        baseUrl: "http://adapter-runtime:8080",
        internalToken: "internal-token",
        fetchImpl,
      });

      const error = await client
        .openStream(validRequest({ options: { stream: true, async: false, timeout_ms: 30_000 } }))
        .then(
          () => null,
          (reason: unknown) => reason,
        );

      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).code).toBe(ERROR_CODES.DEPENDENCY_UNAVAILABLE);
    });
  });

  describe("TC-ADAPTER-CLI-5 流内事件", () => {
    it("按 SSE 帧解析出事件序列", async () => {
      const fetchImpl: FetchLike = async () =>
        streamResponse(200, [
          'event: start\ndata: {"seq":1}\n\n',
          'event: delta\ndata: {"seq":2,"text":"审"}\n\n',
          'event: end\ndata: {"seq":3}\n\n',
        ]);
      const client = new AdapterRuntimeClient({
        baseUrl: "http://adapter-runtime:8080",
        internalToken: "internal-token",
        fetchImpl,
      });

      const events: { event: string; data: Record<string, unknown> }[] = [];
      const stream = await client.openStream(
        validRequest({ options: { stream: true, async: false, timeout_ms: 30_000 } }),
      );
      for await (const event of stream) {
        events.push(event);
      }

      expect(events.map((event) => event.event)).toEqual(["start", "delta", "end"]);
      expect(events[1]!.data).toMatchObject({ seq: 2, text: "审" });
    });
  });

  describe("TC-ADAPTER-CLI-6 传输层失败", () => {
    it("连接失败时抛错（不是平台包络），由应用层判依赖不可用", async () => {
      const fetchImpl: FetchLike = async () => {
        throw new Error("connect ECONNREFUSED");
      };
      const client = new AdapterRuntimeClient({
        baseUrl: "http://adapter-runtime:8080",
        internalToken: "internal-token",
        fetchImpl,
      });

      const error = await client.invoke(validRequest()).then(
        () => null,
        (reason: unknown) => reason,
      );

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain("ECONNREFUSED");
      expect(error).not.toBeInstanceOf(PlatformError);
    });
  });

  describe("TC-ADAPTER-CLI-7 超时", () => {
    it("超过生效超时 + 宽限后中止请求", async () => {
      const fetchImpl: FetchLike = (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        });
      const client = new AdapterRuntimeClient({
        baseUrl: "http://adapter-runtime:8080",
        internalToken: "internal-token",
        fetchImpl,
        timeoutGraceMs: 10,
      });

      const error = await client
        .invoke(validRequest({ options: { stream: false, async: false, timeout_ms: 20 } }))
        .then(
          () => null,
          (reason: unknown) => reason,
        );

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("adapter runtime request timeout");
    });
  });

  describe("TC-ADAPTER-CLI-8 地址规整", () => {
    it("去掉 baseUrl 末尾的斜杠，避免拼出双斜杠路径", async () => {
      const calls: RecordedCall[] = [];
      const fetchImpl: FetchLike = async (url, init) => {
        calls.push({ url, init });
        return textResponse(200, successEnvelope(null));
      };
      const client = new AdapterRuntimeClient({
        baseUrl: "http://adapter-runtime:8080/",
        internalToken: "internal-token",
        fetchImpl,
      });

      await client.invoke(validRequest());

      expect(calls[0]!.url).toBe("http://adapter-runtime:8080/internal/adapter-runtime/v1/invoke");
    });
  });
});

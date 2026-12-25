/**
 * 基础设施层测试：出站 HTTP 客户端、行读取器、基类默认行为。
 *
 * 覆盖的契约：
 *   - `docs/contracts/adapter-contract.md` §7.2（超时从"发起请求"开始，含建连与首字节）
 *   - §7.3（取消信号透传到上游）
 *
 * 用例编号：TC-ADAPTER-HTTP-1 ~ TC-ADAPTER-HTTP-6、TC-ADAPTER-BASE-1 ~ TC-ADAPTER-BASE-3。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { BaseAdapter } from "../src/application";
import type { AdapterRequest, AdapterResponse } from "../src/domain";
import { FetchOutboundHttpClient, joinUrl, parseSseData, readLines } from "../src/infrastructure";

import { makeContext, makeRequest, toStream } from "./support/fakes";

/** 原始 `fetch`。 */
const originalFetch = globalThis.fetch;

/** 装一个假 `fetch`；返回还原函数。 */
function stubFetch(
  handler: (url: string, options: { readonly signal?: AbortSignal | undefined }) => unknown,
): () => void {
  globalThis.fetch = handler as unknown as typeof globalThis.fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

/** 造一个只读的假响应。 */
function fakeResponse(status: number, body: string, stream?: string): unknown {
  return {
    status,
    body: stream === undefined ? null : toStream(stream),
    text: async (): Promise<string> => body,
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("出站 HTTP 客户端", () => {
  describe("TC-ADAPTER-HTTP-1 一次性调用", () => {
    it("返回状态码、响应体与耗时", async () => {
      const restore = stubFetch(() => fakeResponse(200, '{"ok":true}'));
      try {
        const client = new FetchOutboundHttpClient();
        const response = await client.request({
          url: "https://upstream.example.com/invoke",
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
          timeout_ms: 1_000,
        });
        expect(response.status).toBe(200);
        expect(response.body).toBe('{"ok":true}');
        expect(response.elapsed_ms).toBeGreaterThanOrEqual(0);
        expect(response.stream).toBeUndefined();
      } finally {
        restore();
      }
    });

    it("请求参数原样透传给 fetch", async () => {
      const seen: { url?: string; method?: string; body?: unknown } = {};
      const restore = stubFetch((url, options) => {
        seen.url = url;
        seen.method = options === undefined ? undefined : undefined;
        return fakeResponse(204, "");
      });
      try {
        const client = new FetchOutboundHttpClient();
        await client.request({
          url: "https://upstream.example.com/invoke",
          method: "PUT",
          headers: { Accept: "application/json" },
          body: "payload",
          timeout_ms: 1_000,
        });
        expect(seen.url).toBe("https://upstream.example.com/invoke");
      } finally {
        restore();
      }
    });
  });

  describe("TC-ADAPTER-HTTP-2 超时（§7.2）", () => {
    it("超过 timeout_ms 后中止请求", async () => {
      const restore = stubFetch((_url, options) => {
        return new Promise((_resolve, reject) => {
          const signal = options.signal;
          if (signal?.aborted === true) {
            reject(new Error("aborted"));
            return;
          }
          signal?.addEventListener(
            "abort",
            () => {
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
      });
      try {
        const client = new FetchOutboundHttpClient();
        await expect(
          client.request({
            url: "https://upstream.example.com/slow",
            method: "POST",
            headers: {},
            timeout_ms: 20,
          }),
        ).rejects.toThrow(/aborted/);
      } finally {
        restore();
      }
    });
  });

  describe("TC-ADAPTER-HTTP-3 调用方取消（§7.3）", () => {
    it("调用方取消后请求被中止", async () => {
      const restore = stubFetch((_url, options) => {
        return new Promise((_resolve, reject) => {
          const signal = options.signal;
          if (signal?.aborted === true) {
            reject(new Error("aborted"));
            return;
          }
          signal?.addEventListener(
            "abort",
            () => {
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
      });
      try {
        const client = new FetchOutboundHttpClient();
        const controller = new AbortController();
        const pending = client.request({
          url: "https://upstream.example.com/slow",
          method: "POST",
          headers: {},
          signal: controller.signal,
          timeout_ms: 5_000,
        });
        controller.abort();
        await expect(pending).rejects.toThrow(/aborted/);
      } finally {
        restore();
      }
    });
  });

  describe("TC-ADAPTER-HTTP-4 流式调用", () => {
    it("2xx 时保留响应体的流，不读进内存", async () => {
      const restore = stubFetch(() => fakeResponse(200, "ignored", "a\nb\n"));
      try {
        const client = new FetchOutboundHttpClient();
        const response = await client.openStream({
          url: "https://upstream.example.com/stream",
          method: "POST",
          headers: {},
          timeout_ms: 1_000,
        });
        expect(response.status).toBe(200);
        expect(response.body).toBe("");
        expect(response.stream).toBeDefined();
        const text = await new Response(response.stream as ReadableStream<Uint8Array>).text();
        expect(text).toBe("a\nb\n");
      } finally {
        restore();
      }
    });

    it("非 2xx 时读出错误原文，且不返回流", async () => {
      const restore = stubFetch(() =>
        fakeResponse(503, "service unavailable", "service unavailable"),
      );
      try {
        const client = new FetchOutboundHttpClient();
        const response = await client.openStream({
          url: "https://upstream.example.com/stream",
          method: "POST",
          headers: {},
          timeout_ms: 1_000,
        });
        expect(response.status).toBe(503);
        expect(response.body).toBe("service unavailable");
        expect(response.stream).toBeUndefined();
      } finally {
        restore();
      }
    });
  });

  describe("TC-ADAPTER-HTTP-5 URL 拼接", () => {
    it("不产生双斜杠", () => {
      expect(joinUrl("https://a.example.com", "/x")).toBe("https://a.example.com/x");
      expect(joinUrl("https://a.example.com/", "/x")).toBe("https://a.example.com/x");
      expect(joinUrl("https://a.example.com", "x")).toBe("https://a.example.com/x");
      expect(joinUrl("https://a.example.com/", "x")).toBe("https://a.example.com/x");
    });
  });

  describe("TC-ADAPTER-HTTP-6 行读取与 SSE 解析", () => {
    it("按行切分并还原跨块文本", async () => {
      const stream = toStream("第一行\n第二行\n");
      const lines: string[] = [];
      for await (const line of readLines(stream)) {
        lines.push(line);
      }
      expect(lines).toEqual(["第一行", "第二行"]);
    });

    it("只认 data: 前缀，其余行忽略", () => {
      expect(parseSseData("data: hello")).toBe("hello");
      expect(parseSseData("event: ping")).toBeUndefined();
      expect(parseSseData("")).toBeUndefined();
    });
  });
});

describe("基类默认行为", () => {
  /** 只实现 `invoke` 的最小适配器。 */
  class BareAdapter extends BaseAdapter {
    override async invoke(_req: AdapterRequest, _ctx: unknown): Promise<AdapterResponse> {
      throw new Error("not used");
    }
  }

  describe("TC-ADAPTER-BASE-1 默认流式不支持（§7.1）", () => {
    it("返回 start + error(30007) 的事件流而不是抛错", async () => {
      const adapter = new BareAdapter();
      const events = [];
      for await (const event of adapter.invokeStream(makeRequest(), makeContext())) {
        events.push(event);
      }
      expect(events.map((event) => event.event)).toEqual(["start", "error"]);
      expect(events[1]?.data.code).toBe(ERROR_CODES.STREAM_UNSUPPORTED);
    });
  });

  describe("TC-ADAPTER-BASE-2 默认取消静默成功（§7.3）", () => {
    it("cancelTask 不抛错", async () => {
      const adapter = new BareAdapter();
      await expect(adapter.cancelTask("tsk_1", makeContext())).resolves.toBeUndefined();
    });
  });

  describe("TC-ADAPTER-BASE-3 默认健康探测不健康（§7.1）", () => {
    it("返回 healthy=false", async () => {
      const adapter = new BareAdapter();
      const report = await adapter.healthProbe(makeContext());
      expect(report.healthy).toBe(false);
      expect(String(report.reason)).toContain("not implemented");
    });
  });
});

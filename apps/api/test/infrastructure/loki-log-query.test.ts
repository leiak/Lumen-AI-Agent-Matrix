/**
 * Loki 日志查询客户端（基础设施层）测试。
 *
 * 覆盖的契约：
 *   - `docs/platform/observability.md` §8（O-23：对外只走平台查询服务，
 *     不把 Loki 的端点直接暴露给租户）；
 *   - `docs/operations/config-env.md` §6（`LOKI_URL` / `LOKI_TENANT_ID` /
 *     `LOKI_QUERY_TIMEOUT_MS` / `LOKI_QUERY_MAX_LIMIT`）；
 *   - C-12（平台侧失败必有非 2xx）、C-18（错误包络字段集恒定）。
 *
 * ## 这里的断言是**照着实测的线上形状**写的
 *
 * Loki 3.1.1 的 `query_range` 响应有两种形态：
 *   - 默认：结构化元数据被**合并进** `stream`；
 *   - 带 `X-Loki-Response-Encoding-Flags: categorize-labels`：
 *     `stream` 只剩索引标签，元数据落在每个 value 的**第三个元素**里
 *     `{"structuredMetadata": {...}}`。
 *
 * 平台用第二种——因为第一种会把 `agentvisor_level` 之类的高维属性混进
 * **索引标签**，那会让 stream 基数随属性维度爆炸（ADR-0011 §3 决策 7）。
 *
 * 用例编号：TC-LOG-INFRA-1 ~ TC-LOG-INFRA-8。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  LokiLogQuery,
  type LokiFetchLike,
} from "../../src/infrastructure/observability/loki-log-query";

const BASE_URL = "http://loki.test:3100";
const TENANT_ID = "agentvisor";

const SELECTOR =
  '{agentvisor_tenant_id="tn_A", agentvisor_project_id="prj_A", agentvisor_agent_id="agt_A"}';

/** 记录调用并返回预置响应的假 fetch。 */
function fakeFetch(
  responder: (
    url: string,
    init?: { readonly signal?: AbortSignal },
  ) => {
    readonly status: number;
    readonly ok: boolean;
    text(): Promise<string>;
  },
): { fetchImpl: LokiFetchLike; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl: LokiFetchLike = async (url, init) => {
    calls.push(url);
    return responder(url, init);
  };
  return { fetchImpl, calls };
}

function jsonResponse(status: number, body: unknown) {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => JSON.stringify(body),
  };
}

describe("Loki 日志查询客户端", () => {
  describe("TC-LOG-INFRA-1 请求形状", () => {
    it("区间查询打到 /loki/api/v1/query_range，并带上 start/end/limit/direction", async () => {
      const { fetchImpl, calls } = fakeFetch(() =>
        jsonResponse(200, { status: "success", data: { resultType: "streams", result: [] } }),
      );
      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      await client.queryRange({
        selector: SELECTOR,
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        limit: 21,
      });

      const url = new URL(calls[0] ?? "");
      expect(url.pathname).toBe("/loki/api/v1/query_range");
      expect(url.searchParams.get("query")).toBe(SELECTOR);
      expect(url.searchParams.get("start")).toBe("2026-12-20T08:00:00.000Z");
      expect(url.searchParams.get("end")).toBe("2026-12-20T09:00:00.000Z");
      expect(url.searchParams.get("limit")).toBe("21");
      expect(url.searchParams.get("direction")).toBe("backward");
    });

    it("请求带上租户头与 categorize-labels 标记", async () => {
      let headers: Record<string, string> | undefined;
      const fetchImpl: LokiFetchLike = async (_url, init) => {
        headers = init?.headers;
        return jsonResponse(200, { status: "success", data: { result: [] } });
      };

      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      await client.queryRange({
        selector: SELECTOR,
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        limit: 21,
      });

      expect(headers?.["X-Scope-OrgID"]).toBe(TENANT_ID);
      expect(headers?.["X-Loki-Response-Encoding-Flags"]).toBe("categorize-labels");
    });

    it("计数查询打到 /loki/api/v1/query，用 count_over_time 表达式", async () => {
      const { fetchImpl, calls } = fakeFetch(() =>
        jsonResponse(200, { status: "success", data: { resultType: "vector", result: [] } }),
      );
      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      await client.countEntries({
        selector: SELECTOR,
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      const url = new URL(calls[0] ?? "");
      expect(url.pathname).toBe("/loki/api/v1/query");
      expect(url.searchParams.get("query")).toBe(`sum(count_over_time(${SELECTOR} [3600s]))`);
      expect(url.searchParams.get("time")).toBe("2026-12-20T09:00:00.000Z");
    });
  });

  describe("TC-LOG-INFRA-2 响应解析", () => {
    it("索引标签与结构化元数据分开取", async () => {
      const fetchImpl: LokiFetchLike = async () =>
        jsonResponse(200, {
          status: "success",
          data: {
            resultType: "streams",
            result: [
              {
                stream: {
                  agentvisor_tenant_id: "tn_A",
                  agentvisor_project_id: "prj_A",
                  agentvisor_agent_id: "agt_A",
                  service_name: "agentvisor-demo",
                },
                values: [
                  [
                    "1797773539792689152",
                    "canon debug line",
                    {
                      structuredMetadata: {
                        agentvisor_level: "debug",
                        agentvisor_event: "agent.invoke.debug",
                        agentvisor_trace_id: "tr_A",
                      },
                    },
                  ],
                ],
              },
            ],
          },
        });

      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      const entries = await client.queryRange({
        selector: SELECTOR,
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        limit: 21,
      });

      expect(entries).toHaveLength(1);
      expect(entries[0]?.labels["agentvisor_tenant_id"]).toBe("tn_A");
      expect(entries[0]?.labels["service_name"]).toBe("agentvisor-demo");
      expect(entries[0]?.attributes["agentvisor_level"]).toBe("debug");
      expect(entries[0]?.attributes["agentvisor_trace_id"]).toBe("tr_A");
      expect(entries[0]?.line).toBe("canon debug line");
    });

    it("纳秒时间戳被转成 ISO 8601", async () => {
      const fetchImpl: LokiFetchLike = async () =>
        jsonResponse(200, {
          status: "success",
          data: {
            result: [
              {
                stream: { agentvisor_tenant_id: "tn_A" },
                values: [["1797773539792689152", "line"]],
              },
            ],
          },
        });

      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      const entries = await client.queryRange({
        selector: SELECTOR,
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        limit: 21,
      });

      expect(entries[0]?.timestamp).toBe("2026-12-20T13:32:19.792Z");
    });

    it("没有第三个元素时（元数据被合并进 stream）仍能取到元数据", async () => {
      const fetchImpl: LokiFetchLike = async () =>
        jsonResponse(200, {
          status: "success",
          data: {
            result: [
              {
                stream: {
                  agentvisor_tenant_id: "tn_A",
                  agentvisor_project_id: "prj_A",
                  agentvisor_agent_id: "agt_A",
                  service_name: "agentvisor-demo",
                  agentvisor_level: "info",
                },
                values: [["1797773539792689152", "line"]],
              },
            ],
          },
        });

      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      const entries = await client.queryRange({
        selector: SELECTOR,
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        limit: 21,
      });

      expect(entries[0]?.attributes["agentvisor_level"]).toBe("info");
      expect(entries[0]?.labels["agentvisor_tenant_id"]).toBe("tn_A");
    });

    it("空结果返回空数组", async () => {
      const fetchImpl: LokiFetchLike = async () =>
        jsonResponse(200, { status: "success", data: { result: [] } });

      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      const entries = await client.queryRange({
        selector: SELECTOR,
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
        limit: 21,
      });

      expect(entries).toEqual([]);
    });
  });

  describe("TC-LOG-INFRA-3 计数解析", () => {
    it("向量结果里的数值被解析成数字", async () => {
      const fetchImpl: LokiFetchLike = async () =>
        jsonResponse(200, {
          status: "success",
          data: { resultType: "vector", result: [{ metric: {}, value: [1797775200, "42"] }] },
        });

      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      const total = await client.countEntries({
        selector: SELECTOR,
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(total).toBe(42);
    });

    it("空向量按 0 处理", async () => {
      const fetchImpl: LokiFetchLike = async () =>
        jsonResponse(200, { status: "success", data: { resultType: "vector", result: [] } });

      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      const total = await client.countEntries({
        selector: SELECTOR,
        range_start: "2026-12-20T08:00:00.000Z",
        range_end: "2026-12-20T09:00:00.000Z",
      });

      expect(total).toBe(0);
    });
  });

  describe("TC-LOG-INFRA-4 错误语义", () => {
    it("HTTP 非 2xx → 50002", async () => {
      const fetchImpl: LokiFetchLike = async () => jsonResponse(500, { status: "error" });

      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      const error = await client
        .queryRange({
          selector: SELECTOR,
          range_start: "2026-12-20T08:00:00.000Z",
          range_end: "2026-12-20T09:00:00.000Z",
          limit: 21,
        })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(PlatformError);
      expect((error as PlatformError).code).toBe(ERROR_CODES.DEPENDENCY_UNAVAILABLE);
    });

    it("响应体 status != success → 50002（哪怕 HTTP 是 200）", async () => {
      const fetchImpl: LokiFetchLike = async () =>
        jsonResponse(200, { status: "error", errorType: "bad_data", error: "parse error" });

      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      const error = await client
        .queryRange({
          selector: SELECTOR,
          range_start: "2026-12-20T08:00:00.000Z",
          range_end: "2026-12-20T09:00:00.000Z",
          limit: 21,
        })
        .catch((e: unknown) => e);

      expect((error as PlatformError).code).toBe(ERROR_CODES.DEPENDENCY_UNAVAILABLE);
    });

    it("响应不是合法 JSON → 50002", async () => {
      const fetchImpl: LokiFetchLike = async () => ({
        status: 200,
        ok: true,
        text: async () => "<html>not json</html>",
      });

      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      const error = await client
        .queryRange({
          selector: SELECTOR,
          range_start: "2026-12-20T08:00:00.000Z",
          range_end: "2026-12-20T09:00:00.000Z",
          limit: 21,
        })
        .catch((e: unknown) => e);

      expect((error as PlatformError).code).toBe(ERROR_CODES.DEPENDENCY_UNAVAILABLE);
    });

    it("网络异常 → 50002", async () => {
      const fetchImpl: LokiFetchLike = async () => {
        throw new Error("ECONNREFUSED");
      };

      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      const error = await client
        .queryRange({
          selector: SELECTOR,
          range_start: "2026-12-20T08:00:00.000Z",
          range_end: "2026-12-20T09:00:00.000Z",
          limit: 21,
        })
        .catch((e: unknown) => e);

      expect((error as PlatformError).code).toBe(ERROR_CODES.DEPENDENCY_UNAVAILABLE);
    });

    it("错误详情里不出现租户 id（不泄露租户数据）", async () => {
      const fetchImpl: LokiFetchLike = async () => jsonResponse(500, { status: "error" });

      const client = new LokiLogQuery({
        baseUrl: BASE_URL,
        tenantId: TENANT_ID,
        timeoutMs: 1000,
        fetchImpl,
      });

      const error = await client
        .queryRange({
          selector: SELECTOR,
          range_start: "2026-12-20T08:00:00.000Z",
          range_end: "2026-12-20T09:00:00.000Z",
          limit: 21,
        })
        .catch((e: unknown) => e);

      expect(JSON.stringify((error as PlatformError).details)).not.toContain("tn_A");
      expect(JSON.stringify((error as PlatformError).details)).not.toContain("prj_A");
      expect(JSON.stringify((error as PlatformError).details)).not.toContain("agt_A");
    });
  });
});

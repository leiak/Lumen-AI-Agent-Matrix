/**
 * Prometheus 区间查询客户端（基础设施层）的测试。
 *
 * 契约依据：
 *   - `docs/platform/observability.md` §8（O-23：对外只通过平台 `metric_query` 服务，
 *     **不**把 Prometheus 的查询端点直接暴露给租户）；
 *   - `docs/operations/config-env.md` §6（`PROMETHEUS_QUERY_URL` / `PROMETHEUS_QUERY_TIMEOUT_MS`）。
 *
 * ## 为什么这个客户端要单测
 *
 * 它是平台**唯一**通往指标后端的门。两条错在这里都很难被发现：
 *   - **URL 拼错**（少一个 `/api/v1`、把 `query` 写成 `q`）→ 后端返回 200 但
 *     `status != "success"`，如果代码不检查 `status`，就会把**空结果**当成
 *     "这个智能体没有指标"——一个看起来完全正常的假空；
 *   - **不检查 HTTP 状态** → 后端 503 时去解析错误页的 JSON，得到 `undefined`。
 *
 * 所以这里逐条断言：URL 形状、`status` 校验、错误码映射。
 *
 * 用例编号：TC-METRIC-PROM-1 ~ TC-METRIC-PROM-6（区间查询）、
 * TC-METRIC-INST-1 ~ TC-METRIC-INST-14（瞬时查询）。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { PrometheusMetricQuery, type PrometheusFetchLike } from "../src/index";

/** 记录请求并回放预置响应的假 fetch。 */
class RecordingFetch {
  readonly urls: string[] = [];
  response: {
    readonly status: number;
    readonly body: unknown;
  } = { status: 200, body: { status: "success", data: { resultType: "matrix", result: [] } } };
  error: Error | undefined;

  readonly fetch: PrometheusFetchLike = async (url: string) => {
    this.urls.push(url);
    if (this.error !== undefined) {
      throw this.error;
    }
    const payload = JSON.stringify(this.response.body);
    return {
      status: this.response.status,
      ok: this.response.status >= 200 && this.response.status < 300,
      headers: { get: () => null },
      text: async () => payload,
      body: null,
    };
  };
}

const QUERY = {
  expr: 'agent_call_total{tenant_id="tn_a"}',
  range_start: "2026-12-20T08:00:00.000Z",
  range_end: "2026-12-20T09:00:00.000Z",
  step_sec: 60,
};

describe("Prometheus 区间查询客户端", () => {
  let recorder: RecordingFetch;
  let client: PrometheusMetricQuery;

  beforeEach(() => {
    recorder = new RecordingFetch();
    client = new PrometheusMetricQuery({
      baseUrl: "http://prometheus:9090",
      timeoutMs: 5000,
      fetchImpl: recorder.fetch,
    });
  });

  it("TC-METRIC-PROM-1：请求打到 `/api/v1/query_range`，四个参数齐全", async () => {
    await client.queryRange(QUERY);
    expect(recorder.urls).toHaveLength(1);
    const url = new URL(recorder.urls[0] ?? "");
    expect(url.pathname).toBe("/api/v1/query_range");
    expect(url.searchParams.get("query")).toBe(QUERY.expr);
    expect(url.searchParams.get("start")).toBe(QUERY.range_start);
    expect(url.searchParams.get("end")).toBe(QUERY.range_end);
    expect(url.searchParams.get("step")).toBe("60");
  });

  it("TC-METRIC-PROM-2：matrix 结果被解析成序列（标签 + 采样点）", async () => {
    recorder.response = {
      status: 200,
      body: {
        status: "success",
        data: {
          resultType: "matrix",
          result: [
            {
              metric: { tenant_id: "tn_a", agent_id: "agt_a" },
              values: [
                [1766217600, "3"],
                [1766217660, "5"],
              ],
            },
          ],
        },
      },
    };
    const series = await client.queryRange(QUERY);
    expect(series).toHaveLength(1);
    expect(series[0]?.labels).toEqual({ tenant_id: "tn_a", agent_id: "agt_a" });
    expect(series[0]?.points).toHaveLength(2);
    expect(series[0]?.points[0]).toEqual({
      ts: new Date(1766217600 * 1000).toISOString(),
      value: 3,
    });
    expect(series[0]?.points[1]?.value).toBe(5);
  });

  it("TC-METRIC-PROM-3：后端非 2xx → 50002（依赖不可用）", async () => {
    recorder.response = { status: 503, body: { status: "error" } };
    await expect(client.queryRange(QUERY)).rejects.toMatchObject({
      code: ERROR_CODES.DEPENDENCY_UNAVAILABLE,
    });
  });

  it("TC-METRIC-PROM-4：HTTP 200 但 `status != success` → 50002（**不**当成空结果）", async () => {
    recorder.response = {
      status: 200,
      body: { status: "error", errorType: "bad_data", error: "parse error" },
    };
    await expect(client.queryRange(QUERY)).rejects.toMatchObject({
      code: ERROR_CODES.DEPENDENCY_UNAVAILABLE,
    });
  });

  it("TC-METRIC-PROM-5：网络异常 → 50002，且错误详情里**不含**表达式原文", async () => {
    recorder.error = new Error("connect ECONNREFUSED");
    const error = await client.queryRange(QUERY).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: ERROR_CODES.DEPENDENCY_UNAVAILABLE });
    const message = (error as Error).message;
    expect(message).not.toContain("tenant_id");
  });

  it("TC-METRIC-PROM-6：采样值不是数字时该点被丢弃（不把 NaN 交给上层）", async () => {
    recorder.response = {
      status: 200,
      body: {
        status: "success",
        data: {
          resultType: "matrix",
          result: [
            {
              metric: { tenant_id: "tn_a" },
              values: [
                [1766217600, "NaN"],
                [1766217660, "7"],
              ],
            },
          ],
        },
      },
    };
    const series = await client.queryRange(QUERY);
    expect(series[0]?.points).toHaveLength(1);
    expect(series[0]?.points[0]?.value).toBe(7);
  });
});

/**
 * 瞬时查询（`queryInstant`）是**告警引擎取数**的唯一出口。
 *
 * 契约依据：
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 3 第 8 / 9 条：`null` = 无结果（**业务**分支），抛错 = 语法错 / 后端不可用
 *     （**故障**分支）；
 *   - `docs/platform/alert-rules.md` R-40（`null` 按 0 处理，不触发）。
 *
 * ## 这一层必须**逐格**断言
 *
 * 把"后端挂了"读成"没有超标"，M=3 的恢复去抖会在三轮后把**全平台**的
 * `firing` 实例判成 `resolved`。所以"无结果"与"查询失败"必须是**两个**可区分的
 * 结果，而不是同一件事的两种写法。
 *
 * 用例编号：TC-METRIC-INST-1 ~ TC-METRIC-INST-14。
 */
describe("Prometheus 瞬时查询客户端（告警取数出口）", () => {
  let recorder: RecordingFetch;
  let client: PrometheusMetricQuery;

  beforeEach(() => {
    recorder = new RecordingFetch();
    client = new PrometheusMetricQuery({
      baseUrl: "http://prometheus:9090",
      timeoutMs: 5000,
      fetchImpl: recorder.fetch,
    });
  });

  it("TC-METRIC-INST-1：请求打到 `/api/v1/query`，`query` 参数是表达式", async () => {
    recorder.response = {
      status: 200,
      body: { status: "success", data: { resultType: "scalar", result: [1766217600, "0.9"] } },
    };
    await client.queryInstant({ expr: "up{}" });
    const url = new URL(recorder.urls[0] ?? "");
    expect(url.pathname).toBe("/api/v1/query");
    expect(url.searchParams.get("query")).toBe("up{}");
    expect(url.searchParams.get("time")).toBeNull();
  });

  it("TC-METRIC-INST-2：给了 `at` 就带上 `time` 参数", async () => {
    recorder.response = {
      status: 200,
      body: { status: "success", data: { resultType: "scalar", result: [1766217600, "1"] } },
    };
    await client.queryInstant({ expr: "up{}", at: "2026-12-20T08:00:00.000Z" });
    const url = new URL(recorder.urls[0] ?? "");
    expect(url.searchParams.get("time")).toBe("2026-12-20T08:00:00.000Z");
  });

  it("TC-METRIC-INST-3：`scalar` 结果 → 解析出数值", async () => {
    recorder.response = {
      status: 200,
      body: { status: "success", data: { resultType: "scalar", result: [1766217600, "0.9"] } },
    };
    expect(await client.queryInstant({ expr: "up{}" })).toBe(0.9);
  });

  it("TC-METRIC-INST-4：`vector` 结果 → 取**第一条**的值", async () => {
    recorder.response = {
      status: 200,
      body: {
        status: "success",
        data: {
          resultType: "vector",
          result: [
            { metric: { agent_id: "agt_a" }, value: [1766217600, "1.5"] },
            { metric: { agent_id: "agt_b" }, value: [1766217600, "2.5"] },
          ],
        },
      },
    };
    expect(await client.queryInstant({ expr: "up{}" })).toBe(1.5);
  });

  it("TC-METRIC-INST-5：空结果 → `null`（**不是** 0，也不是抛错）", async () => {
    recorder.response = {
      status: 200,
      body: { status: "success", data: { resultType: "vector", result: [] } },
    };
    expect(await client.queryInstant({ expr: "up{}" })).toBeNull();
  });

  it("TC-METRIC-INST-6：值是非有限数（`NaN`）→ `null`", async () => {
    recorder.response = {
      status: 200,
      body: { status: "success", data: { resultType: "scalar", result: [1766217600, "NaN"] } },
    };
    expect(await client.queryInstant({ expr: "up{}" })).toBeNull();
  });

  it("TC-METRIC-INST-7：值是空串 → `null`（**不**静默变成 0）", async () => {
    recorder.response = {
      status: 200,
      body: { status: "success", data: { resultType: "scalar", result: [1766217600, ""] } },
    };
    expect(await client.queryInstant({ expr: "up{}" })).toBeNull();
  });

  it("TC-METRIC-INST-8：结果不是数组 → `null`", async () => {
    recorder.response = {
      status: 200,
      body: { status: "success", data: { resultType: "vector", result: "意外" } },
    };
    expect(await client.queryInstant({ expr: "up{}" })).toBeNull();
  });

  it("TC-METRIC-INST-9：`status != success`（表达式写错）→ 抛错（**不**当成无结果）", async () => {
    recorder.response = {
      status: 200,
      body: { status: "error", errorType: "bad_data", error: "parse error" },
    };
    await expect(client.queryInstant({ expr: "up{" })).rejects.toMatchObject({
      code: ERROR_CODES.DEPENDENCY_UNAVAILABLE,
    });
  });

  it("TC-METRIC-INST-10：后端非 2xx → 抛错（`50002`）", async () => {
    recorder.response = { status: 500, body: { status: "error" } };
    await expect(client.queryInstant({ expr: "up{}" })).rejects.toMatchObject({
      code: ERROR_CODES.DEPENDENCY_UNAVAILABLE,
    });
  });

  it("TC-METRIC-INST-11：网络异常 → 抛错（`50002`）", async () => {
    recorder.error = new Error("connect ECONNREFUSED");
    await expect(client.queryInstant({ expr: "up{}" })).rejects.toMatchObject({
      code: ERROR_CODES.DEPENDENCY_UNAVAILABLE,
    });
  });

  it("TC-METRIC-INST-12：响应不是合法 JSON → 抛错（`50002`）", async () => {
    const brokenFetch: PrometheusFetchLike = async () => ({
      status: 200,
      ok: true,
      headers: { get: () => null },
      text: async () => "<html>502</html>",
      body: null,
    });
    const broken = new PrometheusMetricQuery({
      baseUrl: "http://prometheus:9090",
      timeoutMs: 5000,
      fetchImpl: brokenFetch,
    });
    await expect(broken.queryInstant({ expr: "up{}" })).rejects.toMatchObject({
      code: ERROR_CODES.DEPENDENCY_UNAVAILABLE,
    });
  });

  it("TC-METRIC-INST-13：基地址末尾的斜杠被**去掉**（不产生双斜杠路径）", async () => {
    const trailing = new PrometheusMetricQuery({
      baseUrl: "http://prometheus:9090/",
      timeoutMs: 5000,
      fetchImpl: recorder.fetch,
    });
    recorder.response = {
      status: 200,
      body: { status: "success", data: { resultType: "scalar", result: [1766217600, "1"] } },
    };
    await trailing.queryInstant({ expr: "up{}" });
    const url = new URL(recorder.urls[0] ?? "");
    expect(url.pathname).toBe("/api/v1/query");
  });

  it("TC-METRIC-INST-14：请求带上**超时信号**", async () => {
    let receivedSignal: AbortSignal | undefined;
    const capturingFetch: PrometheusFetchLike = async (_url, init) => {
      receivedSignal = init?.signal;
      return {
        status: 200,
        ok: true,
        headers: { get: () => null },
        text: async () =>
          JSON.stringify({
            status: "success",
            data: { resultType: "scalar", result: [1766217600, "1"] },
          }),
        body: null,
      };
    };
    const capturing = new PrometheusMetricQuery({
      baseUrl: "http://prometheus:9090",
      timeoutMs: 1000,
      fetchImpl: capturingFetch,
    });
    await capturing.queryInstant({ expr: "up{}" });
    expect(receivedSignal).toBeDefined();
  });
});

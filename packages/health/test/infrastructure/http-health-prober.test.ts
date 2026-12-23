/**
 * HTTP 健康探测测试。
 *
 * 覆盖的契约：
 *   - 时序 ① 要点 7：探测失败 → 期望态退回 `draft` + `20008`（HTTP 503）；
 *   - health-heartbeat §4：探测结果只表达"这一次连通性"，不改写观测态；
 *   - ES-61：探测失败原因里**不得**出现凭证明文。
 *
 * 用例编号：TC-HEALTH-PROBE-10 ~ TC-HEALTH-PROBE-21。
 */

import { HttpHealthProber, joinHealthUrl } from "../../src/infrastructure/http-health-prober";
import { requestContext } from "../support/fakes";

const CTX = requestContext();

/** 造一个最小 Response 假实现。 */
function fakeResponse(status: number, body = "ok", bodyThrows = false): Response {
  return {
    status,
    async text(): Promise<string> {
      if (bodyThrows) {
        throw new Error("读取响应体失败");
      }
      return body;
    },
  } as unknown as Response;
}

describe("joinHealthUrl", () => {
  it("TC-HEALTH-PROBE-10 base_url 末尾有斜杠 → 不产生双斜杠", () => {
    expect(joinHealthUrl("http://a.example.com/", "/v1/health")).toBe(
      "http://a.example.com/v1/health",
    );
  });

  it("TC-HEALTH-PROBE-11 base_url 末尾有多个斜杠 → 全部去掉", () => {
    expect(joinHealthUrl("http://a.example.com///", "/v1/health")).toBe(
      "http://a.example.com/v1/health",
    );
  });

  it("TC-HEALTH-PROBE-12 health_path 没有前导斜杠 → 补一个", () => {
    expect(joinHealthUrl("http://a.example.com", "v1/health")).toBe(
      "http://a.example.com/v1/health",
    );
  });

  it("TC-HEALTH-PROBE-13 路径里带查询串 → 原样保留", () => {
    expect(joinHealthUrl("http://a.example.com", "/health?deep=1")).toBe(
      "http://a.example.com/health?deep=1",
    );
  });
});

describe("HttpHealthProber", () => {
  const prober = new HttpHealthProber();
  let fetchMock: jest.SpyInstance;

  afterEach(() => {
    fetchMock?.mockRestore();
  });

  it("TC-HEALTH-PROBE-14 2xx → healthy=true，detail 为 undefined", async () => {
    fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(fakeResponse(200, '{"ok":true}'));

    const result = await prober.probe(CTX, {
      base_url: "http://agent.internal.example.com",
      health_path: "/v1/health",
      timeout_ms: 3000,
    });

    expect(result.healthy).toBe(true);
    expect(result.status).toBe(200);
    expect(result.detail).toBeUndefined();
    expect(result.latency_ms).toBeGreaterThanOrEqual(0);
  });

  it("TC-HEALTH-PROBE-15 3xx 也算健康（重定向后仍可达）", async () => {
    fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(fakeResponse(302));

    const result = await prober.probe(CTX, {
      base_url: "http://agent.internal.example.com",
      health_path: "/v1/health",
      timeout_ms: 3000,
    });

    expect(result.healthy).toBe(true);
  });

  it("TC-HEALTH-PROBE-16 5xx → healthy=false，detail 为 upstream_status_<码>", async () => {
    fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(fakeResponse(503));

    const result = await prober.probe(CTX, {
      base_url: "http://agent.internal.example.com",
      health_path: "/v1/health",
      timeout_ms: 3000,
    });

    expect(result.healthy).toBe(false);
    expect(result.status).toBe(503);
    expect(result.detail).toBe("upstream_status_503");
  });

  it("TC-HEALTH-PROBE-17 404 → healthy=false", async () => {
    fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(fakeResponse(404));

    const result = await prober.probe(CTX, {
      base_url: "http://agent.internal.example.com",
      health_path: "/v1/health",
      timeout_ms: 3000,
    });

    expect(result.healthy).toBe(false);
    expect(result.detail).toBe("upstream_status_404");
  });

  it("TC-HEALTH-PROBE-18 网络异常 → status 为 undefined，detail 来自异常摘要", async () => {
    fetchMock = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));

    const result = await prober.probe(CTX, {
      base_url: "http://agent.internal.example.com",
      health_path: "/v1/health",
      timeout_ms: 3000,
    });

    expect(result.healthy).toBe(false);
    expect(result.status).toBeUndefined();
    expect(result.detail).toBe("Error: ECONNREFUSED");
  });

  it("TC-HEALTH-PROBE-19 抛出非 Error → detail 为 unknown_error", async () => {
    fetchMock = jest.spyOn(globalThis, "fetch").mockRejectedValue("boom");

    const result = await prober.probe(CTX, {
      base_url: "http://agent.internal.example.com",
      health_path: "/v1/health",
      timeout_ms: 3000,
    });

    expect(result.healthy).toBe(false);
    expect(result.detail).toBe("unknown_error");
  });

  it("TC-HEALTH-PROBE-20 读取响应体失败不影响判定（状态码才是依据）", async () => {
    fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(fakeResponse(200, "", true));

    const result = await prober.probe(CTX, {
      base_url: "http://agent.internal.example.com",
      health_path: "/v1/health",
      timeout_ms: 3000,
    });

    expect(result.healthy).toBe(true);
    expect(result.status).toBe(200);
  });

  it("TC-HEALTH-PROBE-21 探测请求不带 Agent Key（出向探测，此时智能体还没拿到凭证）", async () => {
    fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(fakeResponse(200));

    await prober.probe(CTX, {
      base_url: "http://agent.internal.example.com",
      health_path: "/v1/health",
      timeout_ms: 3000,
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://agent.internal.example.com/v1/health");
    expect(init.method).toBe("GET");
    const headers = init.headers as Record<string, string>;
    expect(headers["accept"]).toBe("application/json");
    expect(Object.keys(headers).map((key) => key.toLowerCase())).not.toContain("x-agent-key");
  });
});

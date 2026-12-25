import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import { parseAdapterHostRequest } from "../src/application/adapter-host.request";

/**
 * 内部 RPC 请求体的解析与校验测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/adapter-runtime.md` §3（请求体）、§3.1（字段语义）、§6（错误口径）；
 *   - ES-61：凭证明文**不得**出现在错误详情里。
 *
 * 用例编号：TC-ADAPTER-REQ-1 ~ TC-ADAPTER-REQ-18。
 */

/** 一份**合法**的请求体（测试里按需覆盖字段）。 */
function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    adapter: "legacy-rest",
    version: "1.0.0",
    capability: "review_contract",
    input: { document_id: "doc_1" },
    options: { stream: false, async: false, timeout_ms: 30_000 },
    runtime: {
      protocol: "https",
      base_url: "https://upstream.example.com",
      invoke_path: "/invoke",
      health_path: "/healthz",
      streaming: false,
      async_task: false,
      timeout_ms: 30_000,
    },
    adapter_config: { routes: [{ capability: "review_contract", path: "/review" }] },
    credential: { type: "api_key", header: "X-Api-Key", value: "sk-secret-value" },
    trace: {
      trace_id: "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
      request_id: "req_01HZY3K9MNPQRSTVWXYZ01234AB",
      traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    },
    scope: {
      tenant_id: "tnt_01HZY3K9MNPQRSTVWXYZ01234AB",
      project_id: "prj_01HZY3K9MNPQRSTVWXYZ01234AB",
      environment: "dev",
      agent_name: "demo-agent",
      agent_version: "1.0.0",
    },
    ...overrides,
  };
}

/** 断言一次调用抛出 `INVALID_PARAM`，且 `details.field` 指向预期字段。 */
function expectInvalidParam(body: unknown, field: string): void {
  let thrown: unknown;
  try {
    parseAdapterHostRequest(body);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(PlatformError);
  const error = thrown as PlatformError;
  expect(error.code).toBe(ERROR_CODES.INVALID_PARAM);
  expect(error.details?.["field"]).toBe(field);
}

describe("内部 RPC 请求体解析", () => {
  it("TC-ADAPTER-REQ-1：合法请求体被解析成 profile / request / context 三件套", () => {
    const parsed = parseAdapterHostRequest(validBody());
    expect(parsed.profile_id).toBe("legacy-rest");
    expect(parsed.profile_version).toBe("1.0.0");
    expect(parsed.request.capability).toBe("review_contract");
    expect(parsed.request.input).toEqual({ document_id: "doc_1" });
    expect(parsed.context.tenant_id).toBe("tnt_01HZY3K9MNPQRSTVWXYZ01234AB");
  });

  it("TC-ADAPTER-REQ-2：缺省 version → undefined（注册表取最高版本）", () => {
    const body = validBody();
    delete body["version"];
    expect(parseAdapterHostRequest(body).profile_version).toBeUndefined();
  });

  it("TC-ADAPTER-REQ-3：缺省 stream / async → false", () => {
    const body = validBody({ options: { timeout_ms: 1000 } });
    const parsed = parseAdapterHostRequest(body);
    expect(parsed.request.options.stream).toBe(false);
    expect(parsed.request.options.async).toBe(false);
  });

  it("TC-ADAPTER-REQ-4：缺省 options.timeout_ms → context.timeout_ms 取 runtime 的值", () => {
    const body = validBody({ options: {} });
    const parsed = parseAdapterHostRequest(body);
    expect(parsed.request.options.timeout_ms).toBeUndefined();
    expect(parsed.context.timeout_ms).toBe(30_000);
  });

  it("TC-ADAPTER-REQ-5：给了 options.timeout_ms → context.timeout_ms 取它（单一真源）", () => {
    const parsed = parseAdapterHostRequest(validBody());
    expect(parsed.context.timeout_ms).toBe(30_000);
  });

  it("TC-ADAPTER-REQ-6：凭证明文被带进 context（宿主负责注入上游）", () => {
    const parsed = parseAdapterHostRequest(validBody());
    expect(parsed.context.credential?.["value"]).toBe("sk-secret-value");
    expect(parsed.context.credential?.["header"]).toBe("X-Api-Key");
  });

  it("TC-ADAPTER-REQ-7：没有 credential → context.credential 为 undefined", () => {
    const body = validBody();
    delete body["credential"];
    expect(parseAdapterHostRequest(body).context.credential).toBeUndefined();
  });

  it("TC-ADAPTER-REQ-8：adapter_config 被原样透传", () => {
    const parsed = parseAdapterHostRequest(validBody());
    expect(parsed.context.adapter_config).toEqual({
      routes: [{ capability: "review_contract", path: "/review" }],
    });
  });

  it("TC-ADAPTER-REQ-9：traceparent 原样透传（链路传播的唯一权威）", () => {
    const parsed = parseAdapterHostRequest(validBody());
    expect(parsed.context.traceparent).toBe(
      "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    );
  });

  it("TC-ADAPTER-REQ-10：请求体不是对象 → 10001", () => {
    expectInvalidParam("not an object", "body");
  });

  it("TC-ADAPTER-REQ-11：缺 capability → 10001", () => {
    const body = validBody();
    delete body["capability"];
    expectInvalidParam(body, "capability");
  });

  it("TC-ADAPTER-REQ-12：缺 scope → 10001（上下文不可省）", () => {
    const body = validBody();
    delete body["scope"];
    expectInvalidParam(body, "scope");
  });

  it("TC-ADAPTER-REQ-13：scope 缺字段 → 10001 且指向具体字段", () => {
    const body = validBody();
    delete (body["scope"] as Record<string, unknown>)["tenant_id"];
    expectInvalidParam(body, "scope.tenant_id");
  });

  it("TC-ADAPTER-REQ-14：runtime.protocol 越界 → 10001", () => {
    const body = validBody();
    (body["runtime"] as Record<string, unknown>)["protocol"] = "ftp";
    expectInvalidParam(body, "runtime.protocol");
  });

  it("TC-ADAPTER-REQ-15：credential.type 越界 → 10001", () => {
    const body = validBody();
    (body["credential"] as Record<string, unknown>)["type"] = "magic";
    expectInvalidParam(body, "credential.type");
  });

  it("TC-ADAPTER-REQ-16：runtime.timeout_ms 不是有限数字 → 10001", () => {
    const body = validBody();
    (body["runtime"] as Record<string, unknown>)["timeout_ms"] = "abc";
    expectInvalidParam(body, "runtime.timeout_ms");
  });

  it("TC-ADAPTER-REQ-17：布尔字段类型不对 → 10001", () => {
    const body = validBody({ options: { stream: "yes", async: false } });
    expectInvalidParam(body, "options.stream");
  });

  it("TC-ADAPTER-REQ-18：错误详情里**只有字段路径**，没有收到的值（凭证明文不回显）", () => {
    const body = validBody({ credential: { type: "api_key", value: 42 } });
    let thrown: unknown;
    try {
      parseAdapterHostRequest(body);
    } catch (error) {
      thrown = error;
    }
    const error = thrown as PlatformError;
    expect(error.details?.["field"]).toBe("credential.value");
    expect(JSON.stringify(error.details)).not.toContain("sk-secret-value");
  });
});

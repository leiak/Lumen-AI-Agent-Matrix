import { ERROR_CODES, type FailureEnvelope } from "@agentvisor/protocol";
import {
  AdapterBase,
  normalizeUpstreamResponse,
  type AdapterProfile,
} from "@agentvisor/adapter-sdk";

const CTX = { trace_id: "tr_1", request_id: "req_1" };

describe("normalizeUpstreamResponse", () => {
  it("上游 2xx 且 code=0 → 平台成功包络", () => {
    const result = normalizeUpstreamResponse(200, { code: 0, data: { answer: 42 } }, CTX);
    expect(result.envelope.code).toBe(ERROR_CODES.OK);
    expect(result.envelope.data).toEqual({ answer: 42 });
    expect(result.upstreamStatus).toBe(200);
    expect(result.upstreamCode).toBe(0);
  });

  it("上游 2xx 且**没有** code 字段 → 也视为成功", () => {
    const result = normalizeUpstreamResponse(204, undefined, CTX);
    expect(result.envelope.code).toBe(ERROR_CODES.OK);
    expect(result.upstreamCode).toBe(ERROR_CODES.OK);
  });

  it("上游 2xx 但 code≠0 → 平台失败包络，保留上游业务码语义", () => {
    const result = normalizeUpstreamResponse(200, { code: 30005, message: "bad response" }, CTX);
    expect(result.envelope.code).toBe(30005);
    expect(result.envelope.message).toBe("bad response");
    expect(result.envelope.data).toBeNull();
    expect(result.upstreamCode).toBe(30005);
  });

  it("上游 2xx 且 code≠0 但没有 message → 用默认文案", () => {
    const result = normalizeUpstreamResponse(200, { code: 30005 }, CTX);
    expect(result.envelope.message).toBe("upstream error");
  });

  it("上游非 2xx → 归一化为 DEPENDENCY_UNAVAILABLE，并在 details 记录原始状态", () => {
    const result = normalizeUpstreamResponse(503, { code: 0, message: "unavailable" }, CTX);
    expect(result.envelope.code).toBe(ERROR_CODES.DEPENDENCY_UNAVAILABLE);
    expect(result.envelope.data).toBeNull();
    expect((result.envelope as FailureEnvelope).details).toEqual({ upstream_status: 503 });
    expect(result.upstreamStatus).toBe(503);
  });

  it("上游 4xx 同样归一化（方向性豁免只存在于智能体侧，Adapter 负责收敛）", () => {
    const result = normalizeUpstreamResponse(401, undefined, CTX);
    expect(result.envelope.code).toBe(ERROR_CODES.DEPENDENCY_UNAVAILABLE);
    expect((result.envelope as FailureEnvelope).details).toEqual({ upstream_status: 401 });
  });

  it("归一化后的包络一定带 trace_id / request_id / timestamp", () => {
    const result = normalizeUpstreamResponse(200, { code: 0, data: 1 }, CTX);
    expect(result.envelope.trace_id).toBe("tr_1");
    expect(result.envelope.request_id).toBe("req_1");
    expect(result.envelope.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

class DemoAdapter extends AdapterBase<{ input: string }, { output: string }> {
  readonly profile: AdapterProfile = "http-json";

  constructor(private readonly responder: () => { status: number; body?: unknown }) {
    super();
  }

  async invoke(_request: { input: string }): Promise<{ status: number; body?: unknown }> {
    return this.responder();
  }
}

describe("AdapterBase", () => {
  it("call() 把 invoke 结果归一化成平台包络", async () => {
    const adapter = new DemoAdapter(() => ({
      status: 200,
      body: { code: 0, data: { output: "ok" } },
    }));
    const result = await adapter.call({ input: "hi" }, CTX);
    expect(result.envelope.code).toBe(ERROR_CODES.OK);
    expect(result.envelope.data).toEqual({ output: "ok" });
    expect(adapter.profile).toBe("http-json");
  });

  it("call() 对上游失败同样归一化", async () => {
    const adapter = new DemoAdapter(() => ({ status: 500, body: { code: 0 } }));
    const result = await adapter.call({ input: "hi" }, CTX);
    expect(result.envelope.code).toBe(ERROR_CODES.DEPENDENCY_UNAVAILABLE);
    expect((result.envelope as FailureEnvelope).details).toEqual({ upstream_status: 500 });
  });

  it("上游没有 body 时按 undefined 处理", async () => {
    const adapter = new DemoAdapter(() => ({ status: 200 }));
    const result = await adapter.call({ input: "hi" }, CTX);
    expect(result.envelope.code).toBe(ERROR_CODES.OK);
    expect(result.envelope.data).toBeUndefined();
  });
});

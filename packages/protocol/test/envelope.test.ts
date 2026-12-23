import {
  ERROR_CODES,
  failureEnvelope,
  httpStatusFor,
  isSuccess,
  successEnvelope,
} from "@agentvisor/protocol";

const CTX = {
  trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  timestamp: "2026-01-01T00:00:00.000Z",
};

describe("successEnvelope", () => {
  it("成功包络的 6 个字段一个不少，且 code 恒为 0", () => {
    const envelope = successEnvelope({ id: "agt_1" }, CTX);
    expect(Object.keys(envelope).sort()).toEqual([
      "code",
      "data",
      "message",
      "request_id",
      "timestamp",
      "trace_id",
    ]);
    expect(envelope.code).toBe(ERROR_CODES.OK);
    expect(envelope.message).toBe("success");
    expect(envelope.data).toEqual({ id: "agt_1" });
    expect(envelope.trace_id).toBe(CTX.trace_id);
    expect(envelope.request_id).toBe(CTX.request_id);
    expect(envelope.timestamp).toBe(CTX.timestamp);
  });

  it("成功包络不带 details", () => {
    expect(successEnvelope(null, CTX)).not.toHaveProperty("details");
  });

  it("未给 timestamp 时自动补当前时间（ISO 8601）", () => {
    const envelope = successEnvelope(1, { trace_id: CTX.trace_id, request_id: CTX.request_id });
    expect(envelope.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});

describe("failureEnvelope", () => {
  it("失败包络的 data 恒为 null", () => {
    const envelope = failureEnvelope(ERROR_CODES.AGENT_NOT_FOUND, "智能体不存在", CTX);
    expect(envelope.data).toBeNull();
    expect(envelope.code).toBe(ERROR_CODES.AGENT_NOT_FOUND);
    expect(envelope.message).toBe("智能体不存在");
  });

  it("code 为 0 时拒绝构造失败包络", () => {
    expect(() => failureEnvelope(ERROR_CODES.OK, "假的失败", CTX)).toThrow(
      /失败包络的 code 不能是 0/,
    );
  });

  it("details 可选：不给就没有该字段，给了才出现", () => {
    const without = failureEnvelope(ERROR_CODES.AGENT_NOT_FOUND, "x", CTX);
    expect(without).not.toHaveProperty("details");

    const withDetails = failureEnvelope(ERROR_CODES.AGENT_NOT_FOUND, "x", CTX, {
      agent_id: "agt_1",
    });
    expect(withDetails.details).toEqual({ agent_id: "agt_1" });
  });

  it("未给 timestamp 时自动补当前时间", () => {
    const envelope = failureEnvelope(ERROR_CODES.AGENT_NOT_FOUND, "x", {
      trace_id: CTX.trace_id,
      request_id: CTX.request_id,
    });
    expect(envelope.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe("httpStatusFor", () => {
  it("已登记的码返回对应 HTTP 状态", () => {
    expect(httpStatusFor(ERROR_CODES.OK)).toBe(200);
    expect(httpStatusFor(ERROR_CODES.AGENT_NOT_FOUND)).toBe(404);
  });

  it("未登记的码返回 undefined", () => {
    expect(httpStatusFor(-1)).toBeUndefined();
  });
});

describe("isSuccess", () => {
  it("只以 code 判定，不看 message", () => {
    expect(isSuccess(successEnvelope(1, CTX))).toBe(true);
    expect(isSuccess(failureEnvelope(ERROR_CODES.AGENT_NOT_FOUND, "x", CTX))).toBe(false);
  });
});

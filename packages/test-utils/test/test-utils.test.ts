import { ERROR_CODES, failureEnvelope, successEnvelope } from "@agentvisor/protocol";
import {
  FIXED_REQUEST_ID,
  FIXED_TRACE_ID,
  expectFailure,
  expectSuccess,
  tenantFixture,
} from "@agentvisor/test-utils";

const CTX = {
  trace_id: FIXED_TRACE_ID,
  request_id: FIXED_REQUEST_ID,
  timestamp: "2026-01-01T00:00:00.000Z",
};

describe("tenantFixture", () => {
  it("默认夹具的字段带正确前缀", () => {
    const fixture = tenantFixture();
    expect(fixture.tenant_id.startsWith("tnt_")).toBe(true);
    expect(fixture.project_id.startsWith("prj_")).toBe(true);
    expect(fixture.agent_id.startsWith("agt_")).toBe(true);
    expect(fixture.subject.startsWith("usr_")).toBe(true);
  });

  it("overrides 可以覆盖任意字段", () => {
    const fixture = tenantFixture({ tenant_id: "tnt_custom" });
    expect(fixture.tenant_id).toBe("tnt_custom");
    expect(fixture.project_id).toBe("prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
  });
});

describe("expectSuccess", () => {
  it("成功包络通过", () => {
    expect(() => expectSuccess(successEnvelope(1, CTX))).not.toThrow();
  });

  it("失败包络抛错", () => {
    const envelope = failureEnvelope(ERROR_CODES.AGENT_NOT_FOUND, "x", CTX);
    expect(() => expectSuccess(envelope)).toThrow(/期望成功包络/);
  });
});

describe("expectFailure", () => {
  it("失败包络通过", () => {
    const envelope = failureEnvelope(ERROR_CODES.AGENT_NOT_FOUND, "x", CTX);
    expect(() => expectFailure(envelope)).not.toThrow();
  });

  it("期望码不匹配时抛错", () => {
    const envelope = failureEnvelope(ERROR_CODES.AGENT_NOT_FOUND, "x", CTX);
    expect(() => expectFailure(envelope, ERROR_CODES.INTERNAL_ERROR)).toThrow(/期望错误码/);
  });

  it("成功包络抛错", () => {
    expect(() => expectFailure(successEnvelope(1, CTX))).toThrow(/期望失败包络/);
  });

  it("失败包络的 data 不是 null 时抛错", () => {
    const broken = { ...failureEnvelope(ERROR_CODES.AGENT_NOT_FOUND, "x", CTX), data: { a: 1 } };
    expect(() => expectFailure(broken)).toThrow(/data 必须恒为 null/);
  });
});

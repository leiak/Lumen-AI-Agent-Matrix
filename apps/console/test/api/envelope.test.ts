/**
 * 包络解包与错误分类的断言。
 *
 * 真源：`docs/contracts/response-envelope.md`（C-18）与
 * `docs/platform/console-views.md` §2.2。
 *
 * 关键规则：
 *   - 包络恒定 6 字段；`details` 只在失败且有内容时出现；
 *   - 失败时 `data` 恒为 `null`；
 *   - **失败判定是双重的**：HTTP 非 2xx **或** `code !== 0` 都算失败；
 *   - 任何错误都必须带 `trace_id`（CV-04）。
 */
import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "@agentvisor/protocol";

import { ApiError, isEnvelope, toApiError, unwrapEnvelope } from "../../src/api/envelope";

const OK_ENVELOPE = {
  code: 0,
  message: "success",
  data: { id: "agt_1" },
  trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  request_id: "req_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  timestamp: "2026-12-12T07:30:00.123Z",
};

describe("unwrapEnvelope", () => {
  it("code === 0 时返回 data", () => {
    expect(unwrapEnvelope<{ id: string }>(OK_ENVELOPE)).toEqual({ id: "agt_1" });
  });

  it("code !== 0 时抛出带 trace_id 与 details 的 ApiError", () => {
    const failed = {
      ...OK_ENVELOPE,
      code: ERROR_CODES.ROLE_FORBIDDEN,
      message: "role forbidden",
      data: null,
      details: { required_action: "agent:update", role: "viewer" },
    };

    try {
      unwrapEnvelope(failed);
      expect.unreachable("应当抛出 ApiError");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      const apiError = error as ApiError;
      expect(apiError.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(apiError.message).toBe("role forbidden");
      expect(apiError.traceId).toBe("tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
      expect(apiError.requestId).toBe("req_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
      expect(apiError.details).toEqual({ required_action: "agent:update", role: "viewer" });
    }
  });

  it("code === 0 但 data 为 null 时也算失败（成功必须有载荷）", () => {
    expect(() => unwrapEnvelope({ ...OK_ENVELOPE, data: null })).toThrow(ApiError);
  });
});

describe("toApiError", () => {
  it("HTTP 非 2xx 即使 code === 0 也判失败", () => {
    const error = toApiError(500, OK_ENVELOPE);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.httpStatus).toBe(500);
    expect(error.traceId).toBe("tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8");
  });

  it("HTTP 2xx 但 code !== 0 也判失败", () => {
    const error = toApiError(200, { ...OK_ENVELOPE, code: ERROR_CODES.NOT_FOUND, data: null });
    expect(error.code).toBe(ERROR_CODES.NOT_FOUND);
    expect(error.httpStatus).toBe(200);
  });

  it("响应体不是包络时归类为序列化错误，并保留 HTTP 状态", () => {
    const error = toApiError(502, "<html>bad gateway</html>");
    expect(error.code).toBe(ERROR_CODES.SERIALIZATION_ERROR);
    expect(error.httpStatus).toBe(502);
  });

  it("错误对象始终带 trace_id（CV-04）", () => {
    const error = toApiError(503, { message: "no envelope" });
    expect(error.traceId).not.toBe("");
  });
});

describe("isEnvelope", () => {
  it("识别合法包络", () => {
    expect(isEnvelope(OK_ENVELOPE)).toBe(true);
  });

  it("拒绝缺字段的对象", () => {
    expect(isEnvelope({ code: 0, message: "success" })).toBe(false);
    expect(isEnvelope(null)).toBe(false);
    expect(isEnvelope("string")).toBe(false);
  });
});

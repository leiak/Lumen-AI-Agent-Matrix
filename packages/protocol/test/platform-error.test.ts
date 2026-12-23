/**
 * `PlatformError` 的单元测试。
 *
 * 关键断言：`code → HTTP` 是**函数**（ADR-0008 / C-12）——
 * 同一个码永远映射到同一个 HTTP 状态，而不同的码可以共享同一个状态。
 */

import { ERROR_CODES, httpStatusOf } from "../src/error-codes";
import { PlatformError, idempotencyKeyConflict, manifestInvalid } from "../src/platform-error";

describe("PlatformError", () => {
  it("携带码值、消息与 details", () => {
    const error = new PlatformError(ERROR_CODES.MANIFEST_INVALID, "校验失败", { errors: [] });
    expect(error.code).toBe(ERROR_CODES.MANIFEST_INVALID);
    expect(error.message).toBe("校验失败");
    expect(error.details).toEqual({ errors: [] });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("PlatformError");
  });

  it("httpStatus 与真源的映射一致", () => {
    const error = new PlatformError(ERROR_CODES.MANIFEST_INVALID, "x");
    expect(error.httpStatus).toBe(httpStatusOf(ERROR_CODES.MANIFEST_INVALID));
  });

  it("不同错误码可以共享同一个 HTTP 状态（code → HTTP 是函数，不是双射）", () => {
    const a = new PlatformError(ERROR_CODES.MANIFEST_INVALID, "x");
    const b = new PlatformError(ERROR_CODES.CAPABILITY_DUPLICATE, "y");
    expect(a.httpStatus).toBe(b.httpStatus);
    expect(a.code).not.toBe(b.code);
  });

  it("码值不在真源内时拒绝映射 HTTP 状态", () => {
    const error = new PlatformError(99999, "未知码");
    expect(() => error.httpStatus).toThrow(/不在真源内/);
  });
});

describe("便捷构造函数", () => {
  it("manifestInvalid 带上错误明细", () => {
    const error = manifestInvalid([{ path: "/agent/name" }]);
    expect(error.code).toBe(ERROR_CODES.MANIFEST_INVALID);
    expect(error.details?.errors).toEqual([{ path: "/agent/name" }]);
  });

  it("idempotencyKeyConflict 带上幂等键", () => {
    const error = idempotencyKeyConflict("idem-1");
    expect(error.code).toBe(ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT);
    expect(error.details?.idempotency_key).toBe("idem-1");
  });
});

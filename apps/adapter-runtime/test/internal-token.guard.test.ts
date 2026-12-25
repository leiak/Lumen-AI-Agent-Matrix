import type { ExecutionContext } from "@nestjs/common";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import { InternalTokenGuard } from "../src/interface/internal-token.guard";

/**
 * 内部令牌守卫的测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/adapter-runtime.md` §5（认证）、§6（错误口径）。
 *
 * 用例编号：TC-ADAPTER-AUTH-1 ~ TC-ADAPTER-AUTH-11。
 */

/** 令牌值。 */
const TOKEN = "internal-token-value";

/** 造一个只暴露请求头的 `ExecutionContext` 假实现。 */
function contextOf(headers: Record<string, string | string[] | undefined>): ExecutionContext {
  return {
    switchToHttp() {
      return {
        getRequest: () => ({ headers }),
      };
    },
  } as unknown as ExecutionContext;
}

/** 断言守卫拒绝，并返回抛出的错误。 */
function expectRejected(headers: Record<string, string | string[] | undefined>): PlatformError {
  const guard = new InternalTokenGuard(TOKEN);
  let thrown: unknown;
  try {
    guard.canActivate(contextOf(headers));
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(PlatformError);
  const error = thrown as PlatformError;
  expect(error.code).toBe(ERROR_CODES.UNAUTHENTICATED);
  return error;
}

describe("内部令牌守卫", () => {
  it("TC-ADAPTER-AUTH-1：Bearer 令牌正确 → 放行", () => {
    const guard = new InternalTokenGuard(TOKEN);
    expect(guard.canActivate(contextOf({ authorization: `Bearer ${TOKEN}` }))).toBe(true);
  });

  it("TC-ADAPTER-AUTH-2：scheme 大小写不敏感（RFC 6750）", () => {
    const guard = new InternalTokenGuard(TOKEN);
    expect(guard.canActivate(contextOf({ authorization: `bearer ${TOKEN}` }))).toBe(true);
    expect(guard.canActivate(contextOf({ authorization: `BEARER ${TOKEN}` }))).toBe(true);
  });

  it("TC-ADAPTER-AUTH-3：头名大小写不敏感", () => {
    const guard = new InternalTokenGuard(TOKEN);
    expect(guard.canActivate(contextOf({ Authorization: `Bearer ${TOKEN}` }))).toBe(true);
  });

  it("TC-ADAPTER-AUTH-4：令牌**逐字**比对——大小写不同就拒绝", () => {
    expectRejected({ authorization: `Bearer ${TOKEN.toUpperCase()}` });
  });

  it("TC-ADAPTER-AUTH-5：完全不带 Authorization 头 → 401", () => {
    expectRejected({});
  });

  it("TC-ADAPTER-AUTH-6：令牌不匹配 → 401", () => {
    expectRejected({ authorization: "Bearer wrong-token" });
  });

  it("TC-ADAPTER-AUTH-7：scheme 不是 Bearer → 401", () => {
    expectRejected({ authorization: `Basic ${TOKEN}` });
  });

  it("TC-ADAPTER-AUTH-8：没有空格分隔 → 401", () => {
    expectRejected({ authorization: TOKEN });
  });

  it("TC-ADAPTER-AUTH-9：**不区分**「没带」与「带错了」（对外只说未认证）", () => {
    const missing = expectRejected({});
    const wrong = expectRejected({ authorization: "Bearer wrong" });
    expect(missing.details).toEqual(wrong.details);
    expect(missing.message).toBe(wrong.message);
  });

  it("TC-ADAPTER-AUTH-10：Authorization 是数组时取第一项", () => {
    const guard = new InternalTokenGuard(TOKEN);
    expect(guard.canActivate(contextOf({ authorization: [`Bearer ${TOKEN}`] }))).toBe(true);
  });

  it("TC-ADAPTER-AUTH-11：Bearer 后面没有令牌 → 401（空令牌不是「空字符串令牌」）", () => {
    expectRejected({ authorization: "Bearer " });
    expectRejected({ authorization: "Bearer    " });
  });
});

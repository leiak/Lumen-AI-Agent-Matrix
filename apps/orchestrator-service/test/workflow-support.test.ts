/**
 * workflow 侧**通用小工具**的单元测试。
 *
 * 覆盖的是契约 §2.9 里那些"参数是用户写的、越界不能让 worker 崩"的归一化规则，
 * 以及 §2.9 的重试判据（`retry_on` 白名单 vs `retryable` 元数据）。
 *
 * `withTimeout` **不**在这里测——它要用引擎的定时器，只能在工作流上下文里跑。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import {
  describeError,
  isRetryableCode,
  nextBackoffMs,
  readBackoffMs,
  readBackoffMultiplier,
  readMaxAttempts,
  readMaxBackoffMs,
} from "../src/workflow/workflow-support";

describe("节点重试参数的归一化（契约 §2.9）", () => {
  it("TC-ORC-RETRY-5：max_attempts 缺省为 1（不重试）", () => {
    expect(readMaxAttempts(undefined)).toBe(1);
  });

  it("TC-ORC-RETRY-6：max_attempts 收敛到 1~10", () => {
    expect(readMaxAttempts(0)).toBe(1);
    expect(readMaxAttempts(-3)).toBe(1);
    expect(readMaxAttempts(5)).toBe(5);
    expect(readMaxAttempts(99)).toBe(10);
  });

  it("TC-ORC-RETRY-7：backoff_ms 缺省 1000，收敛到 0~600000", () => {
    expect(readBackoffMs(undefined)).toBe(1000);
    expect(readBackoffMs(-1)).toBe(0);
    expect(readBackoffMs(700_000)).toBe(600_000);
  });

  it("TC-ORC-RETRY-8：backoff_multiplier 缺省 2，收敛到 1~10", () => {
    expect(readBackoffMultiplier(undefined)).toBe(2);
    expect(readBackoffMultiplier(0)).toBe(1);
    expect(readBackoffMultiplier(11)).toBe(10);
  });

  it("TC-ORC-RETRY-9：max_backoff_ms 缺省表示不限", () => {
    expect(readMaxBackoffMs(undefined)).toBeUndefined();
    expect(readMaxBackoffMs(-5)).toBe(0);
    expect(readMaxBackoffMs(4_000_000)).toBe(3_600_000);
  });

  it("TC-ORC-RETRY-10：下一次退避按倍数放大，并被上限截断", () => {
    expect(nextBackoffMs(1000, 2, undefined)).toBe(2000);
    expect(nextBackoffMs(1000, 3, undefined)).toBe(3000);
    expect(nextBackoffMs(1000, 2, 1500)).toBe(1500);
  });
});

describe("重试判据（契约 §2.9）", () => {
  it("TC-ORC-RETRY-11：没有错误码就不重试", () => {
    expect(isRetryableCode(undefined, undefined)).toBe(false);
    expect(isRetryableCode(undefined, [ERROR_CODES.AGENT_TIMEOUT])).toBe(false);
  });

  it("TC-ORC-RETRY-12：retry_on 是白名单：列了就只重试列出来的", () => {
    expect(isRetryableCode(ERROR_CODES.AGENT_TIMEOUT, [ERROR_CODES.AGENT_TIMEOUT])).toBe(true);
    expect(isRetryableCode(ERROR_CODES.AGENT_OFFLINE, [ERROR_CODES.AGENT_TIMEOUT])).toBe(false);
  });

  it("TC-ORC-RETRY-13：白名单优先于元数据（用户显式列出的码就是要重试的）", () => {
    // `30001 AGENT_OFFLINE` 在真源里是 `retryable: true`，
    // `30016 DANGEROUS_CAPABILITY_FORBIDDEN` 是 `retryable: false`——
    // 白名单里显式列出它，就该重试。
    expect(
      isRetryableCode(ERROR_CODES.DANGEROUS_CAPABILITY_FORBIDDEN, [
        ERROR_CODES.DANGEROUS_CAPABILITY_FORBIDDEN,
      ]),
    ).toBe(true);
  });

  it("TC-ORC-RETRY-14：retry_on 缺省或为空数组时，按真源的 retryable 元数据判定", () => {
    expect(isRetryableCode(ERROR_CODES.AGENT_OFFLINE, undefined)).toBe(true);
    expect(isRetryableCode(ERROR_CODES.AGENT_OFFLINE, [])).toBe(true);
    expect(isRetryableCode(ERROR_CODES.DANGEROUS_CAPABILITY_FORBIDDEN, undefined)).toBe(false);
  });
});

describe("错误描述", () => {
  it("Error 取 message", () => {
    expect(describeError(new Error("炸了"))).toBe("炸了");
  });

  it("非 Error 取字符串形态", () => {
    expect(describeError("字符串")).toBe("字符串");
  });
});

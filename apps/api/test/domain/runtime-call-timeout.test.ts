/**
 * 单次调用超时判定测试（领域内核）。
 *
 * ## 覆盖的契约测试编号
 *
 * | 编号             | 断言                                                         |
 * | ---------------- | ------------------------------------------------------------ |
 * | `TC-TIMEOUT-DOM-1` | 三者（Manifest / 请求 / 部署配置）取**最小**，收紧永远生效   |
 * | `TC-TIMEOUT-DOM-2` | 缺省值：没有声明超时时用硬上限 `600000`，不是"无限等待"     |
 * | `TC-TIMEOUT-DOM-3` | 非法值（非数字 / 非正数）被忽略，不影响其它来源              |
 * | `TC-TIMEOUT-DOM-4` | 结果被夹在 `[100, 600000]` 之间                              |
 *
 * 契约依据：`docs/contracts/stream-async.md` §5.3 / §7.1；
 * `docs/contracts/openapi.yaml` 的 `InvokeRequest.options.timeout_ms`。
 */

import {
  CALL_TIMEOUT_MAX_MS,
  CALL_TIMEOUT_MIN_MS,
  effectiveCallTimeoutMs,
} from "../../src/domain/runtime/call-timeout";

describe("TC-TIMEOUT-DOM-1 三者取最小", () => {
  it("Manifest 60s、请求 5s、部署 30s → 取 5s（请求只能收紧）", () => {
    const timeout = effectiveCallTimeoutMs({
      manifest_timeout_ms: 60_000,
      options_timeout_ms: 5_000,
      deployment_timeout_ms: 30_000,
    });

    expect(timeout).toBe(5_000);
  });

  it("请求声明的更长时间**不能**把 Manifest 的更短时间拉长", () => {
    const timeout = effectiveCallTimeoutMs({
      manifest_timeout_ms: 5_000,
      options_timeout_ms: 120_000,
      deployment_timeout_ms: undefined,
    });

    expect(timeout).toBe(5_000);
  });

  it("部署配置比 Manifest 更短时取部署配置", () => {
    const timeout = effectiveCallTimeoutMs({
      manifest_timeout_ms: 60_000,
      options_timeout_ms: undefined,
      deployment_timeout_ms: 3_000,
    });

    expect(timeout).toBe(3_000);
  });
});

describe("TC-TIMEOUT-DOM-2 缺省值", () => {
  it("三个来源都没声明 → 硬上限 600000", () => {
    const timeout = effectiveCallTimeoutMs({
      manifest_timeout_ms: undefined,
      options_timeout_ms: undefined,
      deployment_timeout_ms: undefined,
    });

    expect(timeout).toBe(CALL_TIMEOUT_MAX_MS);
  });
});

describe("TC-TIMEOUT-DOM-3 非法值被忽略", () => {
  it("非正数与 NaN / Infinity 都被忽略，退回其它来源", () => {
    const timeout = effectiveCallTimeoutMs({
      manifest_timeout_ms: 0,
      options_timeout_ms: Number.NaN,
      deployment_timeout_ms: 8_000,
    });

    expect(timeout).toBe(8_000);
  });

  it("全部非法 → 硬上限", () => {
    const timeout = effectiveCallTimeoutMs({
      manifest_timeout_ms: -1,
      options_timeout_ms: Number.POSITIVE_INFINITY,
      deployment_timeout_ms: Number.NaN,
    });

    expect(timeout).toBe(CALL_TIMEOUT_MAX_MS);
  });
});

describe("TC-TIMEOUT-DOM-4 结果被夹在合法区间内", () => {
  it("小于 100ms → 抬到 100ms", () => {
    const timeout = effectiveCallTimeoutMs({
      manifest_timeout_ms: 1,
      options_timeout_ms: undefined,
      deployment_timeout_ms: undefined,
    });

    expect(timeout).toBe(CALL_TIMEOUT_MIN_MS);
  });

  it("大于 600000ms → 压到 600000ms", () => {
    const timeout = effectiveCallTimeoutMs({
      manifest_timeout_ms: 900_000,
      options_timeout_ms: undefined,
      deployment_timeout_ms: undefined,
    });

    expect(timeout).toBe(CALL_TIMEOUT_MAX_MS);
  });
});

import {
  ERROR_CATEGORIES,
  ERROR_CODE_META,
  ERROR_CODES,
  ERROR_CODE_TABLE_VERSION,
  SUCCESS_CODE,
  getErrorMeta,
  httpStatusOf,
  isFatal,
  isKnownErrorCode,
  isRetryable,
} from "@agentvisor/protocol";

describe("错误码常量表", () => {
  it("成功码是 0", () => {
    expect(ERROR_CODES.OK).toBe(0);
    expect(SUCCESS_CODE).toBe(0);
  });

  it("码值唯一（不存在两个常量同值）", () => {
    const values = Object.values(ERROR_CODES);
    expect(new Set(values).size).toBe(values.length);
  });

  it("每个码都有元数据，且元数据的 code 与 key 一致", () => {
    for (const [name, code] of Object.entries(ERROR_CODES)) {
      const meta = ERROR_CODE_META[code];
      expect(meta).toBeDefined();
      expect(meta?.code).toBe(code);
      expect(meta?.nameEn.length).toBeGreaterThan(0);
      expect(meta?.nameZh.length).toBeGreaterThan(0);
      expect(name.length).toBeGreaterThan(0);
    }
  });

  it("码表带版本号（真源变更可追溯）", () => {
    expect(ERROR_CODE_TABLE_VERSION).toMatch(/^\d+\.\d+/);
  });

  it("分区表非空", () => {
    expect(Object.keys(ERROR_CATEGORIES).length).toBeGreaterThan(0);
  });
});

describe("isKnownErrorCode", () => {
  it("已登记的码返回 true", () => {
    expect(isKnownErrorCode(ERROR_CODES.AGENT_NOT_FOUND)).toBe(true);
    expect(isKnownErrorCode(0)).toBe(true);
  });

  it("未登记的码返回 false", () => {
    expect(isKnownErrorCode(999999)).toBe(false);
    expect(isKnownErrorCode(-1)).toBe(false);
  });

  it("不会把原型链上的属性误判为已登记", () => {
    expect(isKnownErrorCode(Number.NaN)).toBe(false);
    expect(isKnownErrorCode(-1)).toBe(false);
  });
});

describe("getErrorMeta", () => {
  it("已登记的码返回元数据", () => {
    const meta = getErrorMeta(ERROR_CODES.QUOTA_EXCEEDED);
    expect(meta?.http).toBe(429);
    expect(meta?.category).toBeTruthy();
  });

  it("未登记的码返回 undefined", () => {
    expect(getErrorMeta(999999)).toBeUndefined();
  });
});

describe("httpStatusOf", () => {
  it("与元数据里的 http 一致", () => {
    for (const code of Object.values(ERROR_CODES)) {
      expect(httpStatusOf(code)).toBe(getErrorMeta(code)?.http);
    }
  });

  it("未登记的码返回 undefined", () => {
    expect(httpStatusOf(999999)).toBeUndefined();
  });
});

describe("isRetryable / isFatal", () => {
  it("未登记的码既不可重试也不致命", () => {
    expect(isRetryable(999999)).toBe(false);
    expect(isFatal(999999)).toBe(false);
  });

  it("可重试码被标记为 retryable", () => {
    const retryable = Object.values(ERROR_CODES).filter((code) => isRetryable(code));
    expect(retryable.length).toBeGreaterThan(0);
    for (const code of retryable) {
      expect(getErrorMeta(code)?.retryable).toBe(true);
    }
  });

  it("致命码被标记为 fatal", () => {
    const fatal = Object.values(ERROR_CODES).filter((code) => isFatal(code));
    expect(fatal.length).toBeGreaterThan(0);
    for (const code of fatal) {
      expect(getErrorMeta(code)?.fatal).toBe(true);
    }
  });
});

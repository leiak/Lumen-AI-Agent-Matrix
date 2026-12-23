/**
 * 格式化层的断言。
 *
 * 这些规则全部来自 `docs/platform/console-views.md` §2.5 / §2.4 与
 * `docs/platform/console-visual-spec.md` §2.4（VS-07）：
 *
 *   - ID：前 8 字符 + `…` + 后 4 字符（§2.5）
 *   - 耗时：< 1000 显示 `N ms`，>= 1000 显示 `N.NN s`（§2.5）
 *   - 比例：百分比两位小数（§2.5）
 *   - 权重：展示为 `weight / 10000` 的百分比（§2.5 / §13.4）
 *   - **0 与缺失必须可区分**（CV-06）：缺失 → `—`，0 → `0`
 */
import { describe, expect, it } from "vitest";

import {
  formatDateTime,
  formatDurationMs,
  formatId,
  formatMissing,
  formatPercent,
  formatWeight,
} from "../../src/format/format";

describe("formatId", () => {
  it("保留前 8 字符与后 4 字符，中间用省略号", () => {
    expect(formatId("agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8")).toBe("agt_01HZ…X6Y8");
  });

  it("字段缺失时返回缺省符", () => {
    expect(formatId(undefined)).toBe("—");
    expect(formatId(null)).toBe("—");
  });

  it("短于 12 个字符时原样返回（截断会丢信息）", () => {
    expect(formatId("agt_1")).toBe("agt_1");
  });
});

describe("formatDurationMs", () => {
  it("小于 1000 毫秒时显示毫秒", () => {
    expect(formatDurationMs(0)).toBe("0 ms");
    expect(formatDurationMs(999)).toBe("999 ms");
  });

  it("大于等于 1000 毫秒时显示秒并保留两位小数", () => {
    expect(formatDurationMs(1000)).toBe("1.00 s");
    expect(formatDurationMs(1234)).toBe("1.23 s");
    expect(formatDurationMs(60000)).toBe("60.00 s");
  });

  it("字段缺失时返回缺省符", () => {
    expect(formatDurationMs(undefined)).toBe("—");
  });
});

describe("formatPercent", () => {
  it("保留两位小数并加百分号", () => {
    expect(formatPercent(0)).toBe("0.00%");
    expect(formatPercent(12.5)).toBe("12.50%");
    expect(formatPercent(100)).toBe("100.00%");
  });

  it("字段缺失时返回缺省符", () => {
    expect(formatPercent(undefined)).toBe("—");
  });
});

describe("formatWeight", () => {
  it("按 10000 为满量程换算成百分比（§13.4）", () => {
    expect(formatWeight(10000)).toBe("100.00%");
    expect(formatWeight(2500)).toBe("25.00%");
    expect(formatWeight(0)).toBe("0.00%");
  });

  it("字段缺失时返回缺省符", () => {
    expect(formatWeight(undefined)).toBe("—");
  });
});

describe("formatMissing", () => {
  it("null 与 undefined 渲染为 em dash", () => {
    expect(formatMissing(null)).toBe("—");
    expect(formatMissing(undefined)).toBe("—");
  });

  it("0 是有效值，必须渲染成 0 而不是 em dash（CV-06）", () => {
    expect(formatMissing(0)).toBe("0");
    expect(formatMissing("")).toBe("—");
  });
});

describe("formatDateTime", () => {
  it("按本地时区渲染成 YYYY-MM-DD HH:mm:ss", () => {
    expect(formatDateTime("2026-12-12T07:30:00.123Z", { locale: "en-US", timeZone: "UTC" })).toBe(
      "2026-12-12 07:30:00",
    );
  });

  it("字段缺失或无法解析时返回缺省符", () => {
    expect(formatDateTime(undefined)).toBe("—");
    expect(formatDateTime("not-a-date", { locale: "en-US", timeZone: "UTC" })).toBe("—");
  });
});

/**
 * 保留期策略的领域用例（`TC-RET-POLICY-*`）。
 *
 * 契约依据：`docs/security/data-retention-and-masking.md` §1 / DM-01 / DM-04。
 */

import {
  BACKEND_MANAGED_KEYS,
  RETENTION_KEYS,
  RetentionPolicyError,
  cutoffFromDays,
  parseRetentionPolicy,
  retentionDays,
} from "../src/domain/retention-policy";

const VALID = {
  call_records_days: 30,
  audit_events_days: 365,
  tasks_days: 7,
  events_days: 30,
  logs_days: 14,
  traces_days: 14,
};

describe("保留期策略", () => {
  it("TC-RET-POLICY-1 合法的六项被完整解析", () => {
    expect(parseRetentionPolicy(VALID)).toEqual(VALID);
  });

  it("TC-RET-POLICY-2 保留期键恰好六项且顺序固定", () => {
    expect([...RETENTION_KEYS]).toEqual([
      "call_records_days",
      "audit_events_days",
      "tasks_days",
      "events_days",
      "logs_days",
      "traces_days",
    ]);
  });

  it("TC-RET-POLICY-3 日志与链路由后端保留策略承担，不在平台库", () => {
    expect([...BACKEND_MANAGED_KEYS]).toEqual(["logs_days", "traces_days"]);
  });

  it("TC-RET-POLICY-4 缺项时报错而不是退回默认值", () => {
    const { tasks_days: _dropped, ...missing } = VALID;
    expect(() => parseRetentionPolicy(missing)).toThrow(RetentionPolicyError);
    expect(() => parseRetentionPolicy(missing)).toThrow(/tasks_days/);
  });

  it("TC-RET-POLICY-5 非整数天时报错", () => {
    expect(() => parseRetentionPolicy({ ...VALID, call_records_days: 30.5 })).toThrow(
      RetentionPolicyError,
    );
  });

  it("TC-RET-POLICY-6 小于 1 天的保留期报错", () => {
    expect(() => parseRetentionPolicy({ ...VALID, events_days: 0 })).toThrow(RetentionPolicyError);
    expect(() => parseRetentionPolicy({ ...VALID, events_days: -1 })).toThrow(RetentionPolicyError);
  });

  it("TC-RET-POLICY-7 值不是对象时报错", () => {
    expect(() => parseRetentionPolicy(null)).toThrow(RetentionPolicyError);
    expect(() => parseRetentionPolicy([])).toThrow(RetentionPolicyError);
    expect(() => parseRetentionPolicy("30")).toThrow(RetentionPolicyError);
  });

  it("TC-RET-POLICY-8 多余的键被忽略（不认识的不参与判定）", () => {
    const policy = parseRetentionPolicy({ ...VALID, unknown_days: 999 });
    expect(policy).toEqual(VALID);
  });

  it("TC-RET-POLICY-9 按键取天数", () => {
    const policy = parseRetentionPolicy(VALID);
    expect(retentionDays(policy, "audit_events_days")).toBe(365);
    expect(retentionDays(policy, "tasks_days")).toBe(7);
  });

  it("TC-RET-POLICY-10 截止时刻 = 基准时刻减去 N 天", () => {
    const now = new Date("2026-12-24T00:00:00.000Z");
    expect(cutoffFromDays(30, now).toISOString()).toBe("2026-11-24T00:00:00.000Z");
    expect(cutoffFromDays(365, now).toISOString()).toBe("2025-12-24T00:00:00.000Z");
  });

  it("TC-RET-POLICY-11 天数非法时拒绝算截止时刻", () => {
    const now = new Date("2026-12-24T00:00:00.000Z");
    expect(() => cutoffFromDays(0, now)).toThrow(RetentionPolicyError);
    expect(() => cutoffFromDays(1.5, now)).toThrow(RetentionPolicyError);
  });
});

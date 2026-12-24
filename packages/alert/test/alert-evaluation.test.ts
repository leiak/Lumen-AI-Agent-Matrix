/**
 * 告警的**去抖判定**与**实例状态机**测试（纯函数层）。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` §6（R-15 ~ R-21：去抖 N=2 / M=3）、
 *     §7（R-22 ~ R-25：实例生命周期）、§11（R-39 / R-40：计算示例）、
 *     R-16（未达 M 保持原状态）、R-18（`acked → firing` 回退要清 ack）、R-36；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 8（计数与状态的归零时机）、决策 9（生命周期与抑制）、决策 12（查询失败 ≠ 条件不满足）。
 *
 * ## 为什么这里是**逐格**断言
 *
 * 这一层决定"要不要建实例、要不要恢复、要不要通知"。它错的方式很隐蔽：
 * 计数归零时机差一轮，恢复就被推迟整整三轮；`acked → firing` 忘了清 ack，
 * 实例会永远显示"已被接手"却仍在触发。
 *
 * 所以下面把 (条件满足 × 实例状态 × 当前计数) 的**每一格**都断言出来，
 * 而不是只断言"典型路径"。
 *
 * 用例编号：TC-ALERT-EVAL-1 ~ TC-ALERT-EVAL-20。
 */

import {
  ALERT_EVALUATION_INTERVAL_SEC,
  ALERT_RECOVERY_THRESHOLD,
  ALERT_STRIKE_THRESHOLD,
  evaluateAlertState,
  normalizeMetricValue,
  satisfiesCondition,
  type AlertInstanceState,
} from "@agentvisor/alert/domain";

const FIRING: AlertInstanceState = {
  id: "alt_01ARZ3NDEKTSV4RRFFQ69G5FAV",
  status: "firing",
  started_at: "2026-12-20T08:00:00.000Z",
  ack_by: undefined,
  ack_at: undefined,
};

const ACKED: AlertInstanceState = {
  id: "alt_01ARZ3NDEKTSV4RRFFQ69G5FAV",
  status: "acked",
  started_at: "2026-12-20T08:00:00.000Z",
  ack_by: "0o2abc123",
  ack_at: "2026-12-20T08:05:00.000Z",
};

describe("去抖参数是**平台常量**（R-15 / R-17）", () => {
  it("TC-ALERT-EVAL-1：N=2、M=3、周期 60s", () => {
    expect(ALERT_STRIKE_THRESHOLD).toBe(2);
    expect(ALERT_RECOVERY_THRESHOLD).toBe(3);
    expect(ALERT_EVALUATION_INTERVAL_SEC).toBe(60);
  });
});

describe("触发侧：条件满足（R-15 的静默期）", () => {
  it("TC-ALERT-EVAL-2：第 1 次满足 → 只加计数，**不建实例**、不通知", () => {
    const outcome = evaluateAlertState({
      conditionMet: true,
      strikeCount: 0,
      recoveryCount: 0,
      instance: undefined,
    });
    expect(outcome.action).toBe("none");
    expect(outcome.nextStrikeCount).toBe(1);
    expect(outcome.nextRecoveryCount).toBe(0);
    expect(outcome.notify).toBe(false);
    expect(outcome.transition).toBeUndefined();
  });

  it("TC-ALERT-EVAL-3：第 2 次满足 → 建实例，两个计数归零，发通知", () => {
    const outcome = evaluateAlertState({
      conditionMet: true,
      strikeCount: 1,
      recoveryCount: 0,
      instance: undefined,
    });
    expect(outcome.action).toBe("create");
    expect(outcome.nextStrikeCount).toBe(0);
    expect(outcome.nextRecoveryCount).toBe(0);
    expect(outcome.notify).toBe(true);
    expect(outcome.transition).toBe("firing");
  });

  it("TC-ALERT-EVAL-4：已有 `firing` 实例再满足 → **更新**既有实例，不新建、不通知", () => {
    const outcome = evaluateAlertState({
      conditionMet: true,
      strikeCount: 0,
      recoveryCount: 0,
      instance: FIRING,
    });
    expect(outcome.action).toBe("update");
    expect(outcome.nextStrikeCount).toBe(0);
    expect(outcome.nextRecoveryCount).toBe(0);
    expect(outcome.notify).toBe(false);
    expect(outcome.transition).toBeUndefined();
  });

  it("TC-ALERT-EVAL-5：`acked` 实例第 1 次再满足 → 只加计数", () => {
    const outcome = evaluateAlertState({
      conditionMet: true,
      strikeCount: 0,
      recoveryCount: 0,
      instance: ACKED,
    });
    expect(outcome.action).toBe("none");
    expect(outcome.nextStrikeCount).toBe(1);
    expect(outcome.notify).toBe(false);
  });

  it("TC-ALERT-EVAL-6：`acked` 实例连续再满足 N 次 → 回到 `firing` 并**重新通知**", () => {
    const outcome = evaluateAlertState({
      conditionMet: true,
      strikeCount: 1,
      recoveryCount: 0,
      instance: ACKED,
    });
    expect(outcome.action).toBe("retrigger");
    expect(outcome.nextStrikeCount).toBe(0);
    expect(outcome.nextRecoveryCount).toBe(0);
    expect(outcome.notify).toBe(true);
    expect(outcome.transition).toBe("refiring");
  });
});

describe("恢复侧：条件不满足（R-16 / R-17）", () => {
  it("TC-ALERT-EVAL-7：第 1 次不满足 → 保持原状态，只加恢复计数", () => {
    const outcome = evaluateAlertState({
      conditionMet: false,
      strikeCount: 0,
      recoveryCount: 0,
      instance: FIRING,
    });
    expect(outcome.action).toBe("none");
    expect(outcome.nextRecoveryCount).toBe(1);
    expect(outcome.notify).toBe(false);
    expect(outcome.transition).toBeUndefined();
  });

  it("TC-ALERT-EVAL-8：第 2 次不满足 → 仍未达 M，保持原状态", () => {
    const outcome = evaluateAlertState({
      conditionMet: false,
      strikeCount: 0,
      recoveryCount: 1,
      instance: FIRING,
    });
    expect(outcome.action).toBe("none");
    expect(outcome.nextRecoveryCount).toBe(2);
    expect(outcome.notify).toBe(false);
  });

  it("TC-ALERT-EVAL-9：第 3 次不满足 → 置 `resolved`，发通知", () => {
    const outcome = evaluateAlertState({
      conditionMet: false,
      strikeCount: 0,
      recoveryCount: 2,
      instance: FIRING,
    });
    expect(outcome.action).toBe("resolve");
    expect(outcome.nextStrikeCount).toBe(0);
    expect(outcome.nextRecoveryCount).toBe(0);
    expect(outcome.notify).toBe(true);
    expect(outcome.transition).toBe("resolved");
  });

  it("TC-ALERT-EVAL-10：`acked` 实例同样按 M 恢复", () => {
    const outcome = evaluateAlertState({
      conditionMet: false,
      strikeCount: 0,
      recoveryCount: 2,
      instance: ACKED,
    });
    expect(outcome.action).toBe("resolve");
    expect(outcome.transition).toBe("resolved");
  });

  it("TC-ALERT-EVAL-11：没有实例时不满足 → 只记计数，**没有可恢复的对象**", () => {
    const first = evaluateAlertState({
      conditionMet: false,
      strikeCount: 0,
      recoveryCount: 0,
      instance: undefined,
    });
    expect(first.action).toBe("none");
    expect(first.nextRecoveryCount).toBe(1);

    const third = evaluateAlertState({
      conditionMet: false,
      strikeCount: 0,
      recoveryCount: 2,
      instance: undefined,
    });
    expect(third.action).toBe("none");
    expect(third.nextRecoveryCount).toBe(0);
    expect(third.notify).toBe(false);
  });
});

describe("计数归零时机（决策 8 第 28 条）", () => {
  it("TC-ALERT-EVAL-12：建实例后两个计数都归零", () => {
    const outcome = evaluateAlertState({
      conditionMet: true,
      strikeCount: 1,
      recoveryCount: 2,
      instance: undefined,
    });
    expect(outcome.nextStrikeCount).toBe(0);
    expect(outcome.nextRecoveryCount).toBe(0);
  });

  it("TC-ALERT-EVAL-13：更新既有实例后两个计数都归零", () => {
    const outcome = evaluateAlertState({
      conditionMet: true,
      strikeCount: 3,
      recoveryCount: 1,
      instance: FIRING,
    });
    expect(outcome.nextStrikeCount).toBe(0);
    expect(outcome.nextRecoveryCount).toBe(0);
  });

  it("TC-ALERT-EVAL-14：恢复后两个计数都归零", () => {
    const outcome = evaluateAlertState({
      conditionMet: false,
      strikeCount: 2,
      recoveryCount: 2,
      instance: FIRING,
    });
    expect(outcome.nextStrikeCount).toBe(0);
    expect(outcome.nextRecoveryCount).toBe(0);
  });

  it("TC-ALERT-EVAL-15：条件转不满足时**触发**计数归零（恢复计数从头开始）", () => {
    const outcome = evaluateAlertState({
      conditionMet: false,
      strikeCount: 1,
      recoveryCount: 0,
      instance: undefined,
    });
    expect(outcome.nextStrikeCount).toBe(0);
    expect(outcome.nextRecoveryCount).toBe(1);
  });
});

describe("比较符求值", () => {
  it("TC-ALERT-EVAL-16：五个比较符的方向自洽", () => {
    expect(satisfiesCondition(3, "gt", 2)).toBe(true);
    expect(satisfiesCondition(2, "gt", 2)).toBe(false);
    expect(satisfiesCondition(2, "gte", 2)).toBe(true);
    expect(satisfiesCondition(1, "lt", 2)).toBe(true);
    expect(satisfiesCondition(2, "lt", 2)).toBe(false);
    expect(satisfiesCondition(2, "lte", 2)).toBe(true);
    expect(satisfiesCondition(2, "eq", 2)).toBe(true);
    expect(satisfiesCondition(3, "eq", 2)).toBe(false);
  });

  it("TC-ALERT-EVAL-17：未知比较符按「不满足」处理（不抛错）", () => {
    expect(satisfiesCondition(1, "unknown" as unknown as "gt", 0)).toBe(false);
  });
});

describe("查询成功但无结果 → 按 0 处理（R-40）", () => {
  it("TC-ALERT-EVAL-18：`null` 归一成 0，数字原样", () => {
    expect(normalizeMetricValue(null)).toBe(0);
    expect(normalizeMetricValue(0)).toBe(0);
    expect(normalizeMetricValue(7)).toBe(7);
  });

  it("TC-ALERT-EVAL-19：`null` 归一后，`gt 0` 的条件**不**满足（不误触发）", () => {
    const value = normalizeMetricValue(null);
    expect(satisfiesCondition(value, "gt", 0)).toBe(false);
  });

  it("TC-ALERT-EVAL-20：`null` 归一后，`lt 1` 的条件**满足**（按 0 参与比较）", () => {
    const value = normalizeMetricValue(null);
    expect(satisfiesCondition(value, "lt", 1)).toBe(true);
  });
});

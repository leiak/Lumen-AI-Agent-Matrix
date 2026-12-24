/**
 * `@agentvisor/alert` 的**公开出口**测试。
 *
 * ## 为什么单独测一个 barrel
 *
 * 这个包有**两个**使用方：`apps/api`（规则语义校验 + 共享 SQL 片段）与
 * `apps/worker-alert`（能力表 + 注入 + 去抖 + 评估用例）。两边走的是
 * **同一个** barrel——如果某个导出被改名或漏掉，两个 app 会在**编译期**
 * 才炸，而它们各自单独跑测试时是绿的。
 *
 * 所以这里把"这个包对外承诺了什么"变成一条可断言的事实。
 *
 * 契约依据：
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 14（共享逻辑落包）与决策 14 第 49 条（两侧共用 SQL 片段常量）；
 *   - `docs/platform/alert-rules.md` §4（能力模板表）。
 *
 * 用例编号：TC-ALERT-PKG-1 ~ TC-ALERT-PKG-6。
 */

import {
  ALERT_CAPABILITIES,
  ALERT_EVENT_DEDUPE_SEPARATOR,
  ALERT_METRICS,
  ALERT_STRIKE_THRESHOLD,
  buildAlertExpr,
  buildAlertExpressions,
  evaluateAlertState,
  isPlatformId,
  validateAlertRuleSemantics,
} from "@agentvisor/alert";

describe("`@agentvisor/alert` 的公开出口", () => {
  it("TC-ALERT-PKG-1：能力模板表从包根导出（两个 app 共用同一份）", () => {
    expect(typeof ALERT_CAPABILITIES).toBe("object");
    expect(Object.keys(ALERT_CAPABILITIES).sort()).toEqual([...ALERT_METRICS].sort());
  });

  it("TC-ALERT-PKG-2：去抖阈值从包根导出", () => {
    expect(ALERT_STRIKE_THRESHOLD).toBe(2);
  });

  it("TC-ALERT-PKG-3：注入与状态机从包根导出", () => {
    expect(typeof buildAlertExpressions).toBe("function");
    expect(typeof evaluateAlertState).toBe("function");
    expect(typeof buildAlertExpr).toBe("function");
  });

  it("TC-ALERT-PKG-4：平台 ID 校验从包根导出", () => {
    expect(isPlatformId("tenant", "tn_01ARZ3NDEKTSV4RRFFQ69G5FAV")).toBe(true);
    expect(isPlatformId("tenant", "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV")).toBe(false);
  });

  it("TC-ALERT-PKG-5：规则语义校验从包根导出（`apps/api` 用它）", () => {
    expect(typeof validateAlertRuleSemantics).toBe("function");
  });

  it("TC-ALERT-PKG-6：outbox 去重键分隔符从包根导出（ADR-0010 决策 3）", () => {
    expect(ALERT_EVENT_DEDUPE_SEPARATOR).toBe(":");
  });
});

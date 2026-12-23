/**
 * 版本生命周期领域内核测试（纯函数）。
 *
 * 覆盖的契约：
 *   - version-compat §5：弃用窗口语义——**日历日**、UTC、**当日结束时刻到期**；
 *   - version-compat §5：`retire_after ≤ deprecate_after` 属于配置错误，
 *     按 `deprecate_after` 生效并告警（**忽略** `retire_after`）；
 *   - version-compat §6：状态机 `active → deprecated → retired`，`retired` 是终态；
 *   - LF-09：退役被 `enabled` 部署引用时**不自动退役**。
 *
 * 用例编号：TC-VER-DOM-1 ~ TC-VER-DOM-6。
 */

import {
  applyDeploymentGuard,
  canDeprecate,
  evaluateVersionLifecycle,
  isLifecycleDateExpired,
  parseLifecycleDates,
  resolveEffectiveDates,
  VERSION_TRANSITIONS,
} from "../../src/domain/lifecycle/version-lifecycle";

/** UTC 时刻。 */
const at = (value: string): Date => new Date(value);

describe("版本生命周期领域内核", () => {
  describe("TC-VER-DOM-1 日期到期语义（当日结束时刻到期）", () => {
    it("当天仍未到期（06-30 当天仍是 active）", () => {
      expect(isLifecycleDateExpired("2026-06-30", at("2026-06-30T00:00:00Z"))).toBe(false);
      expect(isLifecycleDateExpired("2026-06-30", at("2026-06-30T23:59:59Z"))).toBe(false);
    });

    it("次日零点起到期", () => {
      expect(isLifecycleDateExpired("2026-06-30", at("2026-07-01T00:00:00Z"))).toBe(true);
    });

    it("按 UTC 日历日判定，不受本地时区影响", () => {
      // 2026-06-30T23:30Z 在 UTC+08:00 已是 07-01 上午，但契约按 UTC 判定。
      expect(isLifecycleDateExpired("2026-06-30", at("2026-06-30T23:30:00Z"))).toBe(false);
      // 当日结束时刻才到期：07-01 当天仍未到期。
      expect(isLifecycleDateExpired("2026-07-01", at("2026-07-01T00:30:00Z"))).toBe(false);
      expect(isLifecycleDateExpired("2026-07-01", at("2026-07-02T00:00:00Z"))).toBe(true);
    });
  });

  describe("TC-VER-DOM-2 生效日期与配置错误", () => {
    it("两个日期齐全且顺序正确 → 原样生效", () => {
      const resolved = resolveEffectiveDates({
        deprecate_after: "2026-06-30",
        retire_after: "2026-12-31",
      });
      expect(resolved).toEqual({
        deprecate_after: "2026-06-30",
        retire_after: "2026-12-31",
        misconfigured: false,
      });
    });

    it("只给 retire_after → 废弃日期退化为它（状态机要求先废弃再下线）", () => {
      const resolved = resolveEffectiveDates({
        deprecate_after: undefined,
        retire_after: "2026-12-31",
      });
      expect(resolved.deprecate_after).toBe("2026-12-31");
      expect(resolved.retire_after).toBe("2026-12-31");
      expect(resolved.misconfigured).toBe(false);
    });

    it("retire_after ≤ deprecate_after → 配置错误：忽略 retire_after 并告警", () => {
      const resolved = resolveEffectiveDates({
        deprecate_after: "2026-06-30",
        retire_after: "2026-06-30",
      });
      expect(resolved.misconfigured).toBe(true);
      expect(resolved.deprecate_after).toBe("2026-06-30");
      expect(resolved.retire_after).toBeUndefined();
    });

    it("retire_after 早于 deprecate_after → 同样是配置错误", () => {
      const resolved = resolveEffectiveDates({
        deprecate_after: "2026-12-31",
        retire_after: "2026-06-30",
      });
      expect(resolved.misconfigured).toBe(true);
      expect(resolved.retire_after).toBeUndefined();
    });
  });

  describe("TC-VER-DOM-3 状态机求值", () => {
    it("active + 未到期 → 无迁移", () => {
      const evaluation = evaluateVersionLifecycle(
        {
          status: "active",
          dates: { deprecate_after: "2026-06-30", retire_after: undefined },
        },
        at("2026-06-01T00:00:00Z"),
      );
      expect(evaluation.status).toBe("active");
      expect(evaluation.transitions).toEqual([]);
    });

    it("active + 废弃日期到期 → 自动转 deprecated", () => {
      const evaluation = evaluateVersionLifecycle(
        {
          status: "active",
          dates: { deprecate_after: "2026-06-30", retire_after: undefined },
        },
        at("2026-07-01T00:00:00Z"),
      );
      expect(evaluation.status).toBe("deprecated");
      expect(evaluation.transitions).toEqual(["deprecate"]);
    });

    it("deprecated + 下线日期到期 → 自动转 retired", () => {
      const evaluation = evaluateVersionLifecycle(
        {
          status: "deprecated",
          dates: { deprecate_after: "2026-06-30", retire_after: "2026-12-31" },
        },
        at("2027-01-01T00:00:00Z"),
      );
      expect(evaluation.status).toBe("retired");
      expect(evaluation.transitions).toEqual(["retire"]);
    });

    it("active 且两个日期都已到期 → 一次性产出两次迁移", () => {
      const evaluation = evaluateVersionLifecycle(
        {
          status: "active",
          dates: { deprecate_after: "2026-06-30", retire_after: "2026-12-31" },
        },
        at("2027-01-01T00:00:00Z"),
      );
      expect(evaluation.transitions).toEqual(["deprecate", "retire"]);
      expect(evaluation.status).toBe("retired");
    });

    it("配置错误时产出告警，且不会自动退役", () => {
      const evaluation = evaluateVersionLifecycle(
        {
          status: "active",
          dates: { deprecate_after: "2026-06-30", retire_after: "2026-06-30" },
        },
        at("2027-01-01T00:00:00Z"),
      );
      expect(evaluation.warnings).toHaveLength(1);
      expect(evaluation.transitions).toEqual(["deprecate"]);
      expect(evaluation.status).toBe("deprecated");
    });
  });

  describe("TC-VER-DOM-4 LF-09 部署引用守卫", () => {
    it("仍被 enabled 部署引用 → 不自动退役，转为 blocked", () => {
      const evaluation = evaluateVersionLifecycle(
        {
          status: "deprecated",
          dates: { deprecate_after: "2026-06-30", retire_after: "2026-12-31" },
        },
        at("2027-01-01T00:00:00Z"),
      );
      const guarded = applyDeploymentGuard(evaluation, true);

      expect(guarded.status).toBe("deprecated");
      expect(guarded.transitions).toEqual([]);
      expect(guarded.blocked).toBe("referenced_by_enabled_deployment");
    });

    it("没有被引用 → 正常退役", () => {
      const evaluation = evaluateVersionLifecycle(
        {
          status: "deprecated",
          dates: { deprecate_after: "2026-06-30", retire_after: "2026-12-31" },
        },
        at("2027-01-01T00:00:00Z"),
      );
      const guarded = applyDeploymentGuard(evaluation, false);

      expect(guarded.status).toBe("retired");
      expect(guarded.transitions).toEqual(["retire"]);
      expect(guarded.blocked).toBeUndefined();
    });

    it("没有退役迁移时守卫不做任何事（不查部署引用）", () => {
      const evaluation = evaluateVersionLifecycle(
        {
          status: "active",
          dates: { deprecate_after: "2026-06-30", retire_after: undefined },
        },
        at("2027-01-01T00:00:00Z"),
      );
      const guarded = applyDeploymentGuard(evaluation, true);

      expect(guarded).toBe(evaluation);
      expect(guarded.blocked).toBeUndefined();
    });
  });

  describe("TC-VER-DOM-5 状态机定义与废弃许可", () => {
    it("retired 是终态", () => {
      expect(VERSION_TRANSITIONS.retired).toEqual([]);
      expect(VERSION_TRANSITIONS.active).toEqual(["deprecated"]);
      expect(VERSION_TRANSITIONS.deprecated).toEqual(["retired"]);
    });

    it("active / deprecated 可废弃，retired 不可", () => {
      expect(canDeprecate("active")).toBe(true);
      expect(canDeprecate("deprecated")).toBe(true);
      expect(canDeprecate("retired")).toBe(false);
    });
  });

  describe("TC-VER-DOM-6 Manifest 生命周期取值", () => {
    it("取到两个合法日期", () => {
      expect(
        parseLifecycleDates({
          lifecycle: { deprecate_after: "2026-06-30", retire_after: "2026-12-31" },
        }),
      ).toEqual({ deprecate_after: "2026-06-30", retire_after: "2026-12-31" });
    });

    it("缺 lifecycle 段 → 两个日期都是 undefined", () => {
      expect(parseLifecycleDates({ agent: {} })).toEqual({
        deprecate_after: undefined,
        retire_after: undefined,
      });
    });

    it("日期形状不对 → 忽略（防御性取值，不信任上游）", () => {
      expect(
        parseLifecycleDates({
          lifecycle: { deprecate_after: "2026-6-30", retire_after: 20261231 },
        }),
      ).toEqual({ deprecate_after: undefined, retire_after: undefined });
    });

    it("manifest 不是对象 → 两个日期都是 undefined", () => {
      expect(parseLifecycleDates(null)).toEqual({
        deprecate_after: undefined,
        retire_after: undefined,
      });
    });
  });
});

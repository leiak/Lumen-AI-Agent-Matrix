/**
 * 告警规则**语义校验**的领域规则测试。
 *
 * 契约依据：`docs/platform/alert-rules.md` R-04（`target_type='project'` ⇒ `target_id` 为 NULL）、
 * R-05（`target_id` 必须与 `target_type` 匹配 ID 前缀）、R-11（阈值量纲）、
 * §2.1（`target_id` 的取值范围）与 `openapi.yaml` 的 `AlertRuleUpsert`
 * （`name` 最长 128 字符、`window_sec ≥ 1`）。
 *
 * ## 为什么这层校验不能省
 *
 * 这些约束**数据库拦不住**：
 *   - `target_id` 是**可空**列，"project 类型却带了一个 agent_id"在库看来完全合法；
 *   - `threshold` 是 `NUMERIC`，比率类能力写 `5` 在库看来也完全合法。
 *
 * 拦不住的后果不是报错，而是**规则永远不触发**——一条看起来正常的规则，
 * 监控着一群它其实没在监控的对象。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  ALERT_RULE_NAME_MAX_LENGTH,
  validateAlertRuleSemantics,
  type AlertRuleDraft,
} from "../../src/domain/alerting/alert-rule-policy";

const AGENT_ID = "agt_0123456789ABCDEFGHJKMNPQRS";
const DEPLOYMENT_ID = "dep_0123456789ABCDEFGHJKMNPQRS";

function draft(overrides: Partial<AlertRuleDraft> = {}): AlertRuleDraft {
  return {
    name: "高错误率",
    target_type: "project",
    target_id: undefined,
    metric: "error_rate",
    operator: "gt",
    threshold: 0.05,
    window_sec: 300,
    severity: "warning",
    ...overrides,
  };
}

describe("告警规则语义校验（R-04 / R-05 / R-11）", () => {
  it("合法规则通过校验", () => {
    expect(() => validateAlertRuleSemantics(draft())).not.toThrow();
  });

  describe("target_type 与 target_id 的耦合（R-04）", () => {
    it("`project` 类型不允许带 target_id", () => {
      expect(() =>
        validateAlertRuleSemantics(draft({ target_type: "project", target_id: AGENT_ID })),
      ).toThrow(PlatformError);
    });

    it("`project` 类型不带 target_id 时通过", () => {
      expect(() => validateAlertRuleSemantics(draft({ target_type: "project" }))).not.toThrow();
    });

    it("`agent` 类型必须带 target_id", () => {
      expect(() => validateAlertRuleSemantics(draft({ target_type: "agent" }))).toThrow(
        PlatformError,
      );
    });

    it("`deployment` 类型必须带 target_id", () => {
      expect(() => validateAlertRuleSemantics(draft({ target_type: "deployment" }))).toThrow(
        PlatformError,
      );
    });
  });

  describe("target_id 的 ID 前缀必须与 target_type 匹配（R-05）", () => {
    it("`agent` 类型配 `agt_` 前缀通过", () => {
      expect(() =>
        validateAlertRuleSemantics(draft({ target_type: "agent", target_id: AGENT_ID })),
      ).not.toThrow();
    });

    it("`agent` 类型配 `dep_` 前缀被拒", () => {
      expect(() =>
        validateAlertRuleSemantics(draft({ target_type: "agent", target_id: DEPLOYMENT_ID })),
      ).toThrow(PlatformError);
    });

    it("`deployment` 类型配 `dep_` 前缀通过", () => {
      expect(() =>
        validateAlertRuleSemantics(draft({ target_type: "deployment", target_id: DEPLOYMENT_ID })),
      ).not.toThrow();
    });

    it("`deployment` 类型配 `agt_` 前缀被拒", () => {
      expect(() =>
        validateAlertRuleSemantics(draft({ target_type: "deployment", target_id: AGENT_ID })),
      ).toThrow(PlatformError);
    });

    it("前缀对但 ULID 部分格式非法照样被拒", () => {
      expect(() =>
        validateAlertRuleSemantics(draft({ target_type: "agent", target_id: "agt_NOT_A_ULID" })),
      ).toThrow(PlatformError);
    });
  });

  describe("阈值量纲（R-11）", () => {
    it("比率类能力的阈值超出 0~1 被拒", () => {
      expect(() => validateAlertRuleSemantics(draft({ threshold: 5 }))).toThrow(PlatformError);
    });

    it("比率类能力的阈值在 0~1 内通过", () => {
      expect(() => validateAlertRuleSemantics(draft({ threshold: 0.05 }))).not.toThrow();
      expect(() => validateAlertRuleSemantics(draft({ threshold: 1 }))).not.toThrow();
      expect(() => validateAlertRuleSemantics(draft({ threshold: 0 }))).not.toThrow();
    });

    it("计数类能力的负阈值被拒", () => {
      expect(() => validateAlertRuleSemantics(draft({ metric: "qps", threshold: -1 }))).toThrow(
        PlatformError,
      );
    });

    it("计数类能力的零阈值通过（`heartbeat_lost > 0` 是平台默认规则）", () => {
      expect(() =>
        validateAlertRuleSemantics(draft({ metric: "heartbeat_lost", threshold: 0 })),
      ).not.toThrow();
    });

    it("时延类能力的负阈值被拒", () => {
      expect(() =>
        validateAlertRuleSemantics(draft({ metric: "p99_latency_ms", threshold: -1 })),
      ).toThrow(PlatformError);
    });

    it("时长类能力的负阈值被拒", () => {
      expect(() =>
        validateAlertRuleSemantics(draft({ metric: "offline_duration_sec", threshold: -1 })),
      ).toThrow(PlatformError);
    });
  });

  describe("字段基本约束", () => {
    it("空规则名被拒", () => {
      expect(() => validateAlertRuleSemantics(draft({ name: "" }))).toThrow(PlatformError);
    });

    it("超长规则名被拒", () => {
      const longName = "x".repeat(ALERT_RULE_NAME_MAX_LENGTH + 1);
      expect(() => validateAlertRuleSemantics(draft({ name: longName }))).toThrow(PlatformError);
    });

    it("恰好 128 字符的规则名通过", () => {
      const name = "x".repeat(ALERT_RULE_NAME_MAX_LENGTH);
      expect(() => validateAlertRuleSemantics(draft({ name }))).not.toThrow();
    });

    it("非正窗口被拒", () => {
      expect(() => validateAlertRuleSemantics(draft({ window_sec: 0 }))).toThrow(PlatformError);
      expect(() => validateAlertRuleSemantics(draft({ window_sec: -60 }))).toThrow(PlatformError);
    });
  });

  describe("错误码与错误详情", () => {
    it("一律是 `10001 INVALID_PARAM`（CT-31），并带 `details.field`", () => {
      try {
        validateAlertRuleSemantics(draft({ target_type: "project", target_id: AGENT_ID }));
        throw new Error("本该抛错");
      } catch (error) {
        expect(error).toBeInstanceOf(PlatformError);
        const platformError = error as PlatformError;
        expect(platformError.code).toBe(ERROR_CODES.INVALID_PARAM);
        expect(platformError.details?.["field"]).toBe("target_id");
        expect(typeof platformError.details?.["reason"]).toBe("string");
      }
    });
  });
});

/**
 * 告警规则的**语义校验**（领域规则）。
 *
 * **契约依据**：
 *   - `docs/platform/alert-rules.md` R-04 / R-05（`target_type` 与 `target_id` 的耦合）、
 *     R-11（阈值量纲）、§2.1（`target_id` 的取值范围）；
 *   - `docs/contracts/openapi.yaml` 的 `AlertRuleUpsert`（`name` 最长 128 字符、
 *     `window_sec ≥ 1`）。
 *
 * ## 这一层管的是数据库**管不住**的约束
 *
 *   - `target_id` 是**可空**列——"project 类型却带了一个 `agt_…`"在库看来完全合法；
 *   - `threshold` 是 `NUMERIC`——比率类能力写 `5` 在库看来也完全合法；
 *   - `name` 是 `TEXT`——超长名字在库看来也完全合法。
 *
 * 拦不住的后果不是报错，而是**规则永远不触发**——一条看起来完全正常的规则，
 * 监控着一群它其实没在监控的对象（或者拿 500% 当错误率阈值）。这类故障
 * 极难发现：控制台上规则是"启用"状态，告警中心一片安静。
 *
 * ## 与接口层的分工
 *
 * 接口层（CT-31）负责**形状**校验：字段在不在、类型对不对、枚举取值合不合法、
 * 有没有未知字段。本层负责**语义**校验：字段之间的约束、量纲、ID 前缀。
 *
 * 两层都用 `10001 INVALID_PARAM` + `details.field`——从调用方的视角，
 * "这个字段的值不合法"本来就是一件事。
 *
 * ## 领域层保持纯 TypeScript
 *
 * 不引 NestJS、不引数据库驱动（工程规范 ES-10）。
 *
 * 本文件原先住在 `apps/api/src/domain/alerting/`，按
 * [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 * 决策 14 上提到 `packages/alert/`——`apps/api` 与 `apps/worker-alert` 共用同一份规则。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import {
  ALERT_METRIC_CLASSES,
  type AlertMetric,
  type AlertOperator,
  type AlertSeverity,
  type AlertTargetType,
} from "./alert-capability";
import { ALERT_AGENT_ID_PATTERN, ALERT_DEPLOYMENT_ID_PATTERN } from "./alert-ids";

/** 规则名最大长度（`AlertRuleUpsert.name.maxLength`）。 */
export const ALERT_RULE_NAME_MAX_LENGTH = 128;

/** 待校验的规则草稿（接口层解析后的形状）。 */
export interface AlertRuleDraft {
  readonly name: string;
  readonly target_type: AlertTargetType;
  /** `target_type='project'` 时必须为 `undefined`。 */
  readonly target_id: string | undefined;
  readonly metric: AlertMetric;
  readonly operator: AlertOperator;
  readonly threshold: number;
  readonly window_sec: number;
  readonly severity: AlertSeverity;
}

/** 抛出一个 `10001` 参数错误。 */
function invalid(field: string, reason: string): never {
  throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 取值非法`, { field, reason });
}

/**
 * 校验规则草稿的**语义**约束。
 *
 * @throws PlatformError `10001 INVALID_PARAM`（`details.field` 指出具体字段）。
 */
export function validateAlertRuleSemantics(draft: AlertRuleDraft): void {
  // ---- 规则名 ---------------------------------------------------------
  if (typeof draft.name !== "string" || draft.name.trim().length === 0) {
    invalid("name", "规则名不能为空");
  }
  if (draft.name.length > ALERT_RULE_NAME_MAX_LENGTH) {
    invalid("name", `规则名最长 ${ALERT_RULE_NAME_MAX_LENGTH} 个字符`);
  }

  // ---- 评估窗口 -------------------------------------------------------
  if (!Number.isInteger(draft.window_sec) || draft.window_sec <= 0) {
    invalid("window_sec", "评估窗口必须是大于 0 的整数秒");
  }

  // ---- 目标类型与目标 ID 的耦合（R-04 / R-05）-------------------------
  if (draft.target_type === "project") {
    if (draft.target_id !== undefined && draft.target_id !== null) {
      invalid("target_id", "target_type 为 project 时不允许指定 target_id");
    }
  } else {
    if (draft.target_id === undefined || draft.target_id === null || draft.target_id.length === 0) {
      invalid("target_id", `target_type 为 ${draft.target_type} 时必须指定 target_id`);
    }
    const pattern =
      draft.target_type === "agent" ? ALERT_AGENT_ID_PATTERN : ALERT_DEPLOYMENT_ID_PATTERN;
    if (!pattern.test(draft.target_id)) {
      invalid(
        "target_id",
        `target_type 为 ${draft.target_type} 时 target_id 必须是 ${
          draft.target_type === "agent" ? "agt_" : "dep_"
        } 前缀 + 26 位 ULID`,
      );
    }
  }

  // ---- 阈值量纲（R-11）-----------------------------------------------
  const metricClass = ALERT_METRIC_CLASSES[draft.metric];
  if (!Number.isFinite(draft.threshold)) {
    invalid("threshold", "阈值必须是有限数值");
  }
  if (metricClass === "ratio") {
    if (draft.threshold < 0 || draft.threshold > 1) {
      invalid("threshold", `能力 ${draft.metric} 的阈值是比例，取值必须在 0 ~ 1 之间`);
    }
  } else if (draft.threshold < 0) {
    invalid("threshold", `能力 ${draft.metric} 的阈值不能为负`);
  }
}

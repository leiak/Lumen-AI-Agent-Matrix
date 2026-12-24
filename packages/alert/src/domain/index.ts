/**
 * 告警的**纯领域逻辑**（不引 NestJS / 数据库驱动 / HTTP 客户端，工程规范 ES-10）。
 */

export {
  ALERT_CAPABILITIES,
  ALERT_CHANNELS,
  ALERT_METRIC_CLASSES,
  ALERT_METRIC_DEFAULT_WINDOW_SEC,
  ALERT_METRICS,
  ALERT_METRIC_TEMPLATES,
  ALERT_OPERATORS,
  ALERT_SEVERITIES,
  ALERT_STATUSES,
  ALERT_TARGET_TYPES,
  buildAlertExpr,
  toPromDuration,
} from "./alert-capability";
export type {
  AlertCapability,
  AlertChannel,
  AlertMetric,
  AlertMetricClass,
  AlertOperator,
  AlertSeverity,
  AlertStatus,
  AlertTargetType,
} from "./alert-capability";

export {
  ALERT_AGENT_ID_PATTERN,
  ALERT_DEPLOYMENT_ID_PATTERN,
  ALERT_ID_PATTERNS,
  isPlatformId,
} from "./alert-ids";
export type { PlatformIdKind } from "./alert-ids";

export {
  ALERT_ALTERNATION_MAX_ENTRIES_DEFAULT,
  batchAgentIds,
  buildAlertExpressions,
} from "./alert-injection";
export type { AlertInjectionOutcome, AlertTargetBinding } from "./alert-injection";

export {
  ALERT_EVALUATION_INTERVAL_SEC,
  ALERT_RECOVERY_THRESHOLD,
  ALERT_STRIKE_THRESHOLD,
  evaluateAlertState,
  normalizeMetricValue,
  satisfiesCondition,
} from "./alert-evaluation";
export type {
  AlertEvaluationInput,
  AlertEvaluationOutcome,
  AlertInstanceState,
  AlertTransition,
} from "./alert-evaluation";

export { ALERT_RULE_NAME_MAX_LENGTH, validateAlertRuleSemantics } from "./alert-rule-policy";
export type { AlertRuleDraft } from "./alert-rule-policy";

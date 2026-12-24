/**
 * 告警的**应用层**：评估用例、通知投递与端口定义。
 */

export type {
  AlertChannelDeliveryResult,
  AlertCommit,
  AlertEvaluationInstance,
  AlertEvaluationRule,
  AlertEvaluationStore,
  AlertNotificationPayload,
  AlertTargetResolverPort,
  AlertTenantScope,
} from "./alert-evaluation.port";

export { EvaluateAlertRulesUseCase } from "./alert-evaluation.usecase";
export type {
  AlertEvaluationOptions,
  AlertEvaluationSummary,
  AlertRuleEvaluationResult,
} from "./alert-evaluation.usecase";

export { RunAlertCycleUseCase } from "./alert-cycle.usecase";
export type {
  AlertCycleSummary,
  AlertTenantDirectory,
  AlertTenantEvaluatorPort,
} from "./alert-cycle.usecase";

export { dispatchAlertNotifications } from "./notification-dispatcher";
export type {
  AlertNotificationChannel,
  NotificationDispatchOptions,
  NotificationDispatchResult,
} from "./notification-dispatcher";

export { describeError, mapWithConcurrency, withTimeout } from "./concurrency";
export type { SettledOutcome } from "./concurrency";

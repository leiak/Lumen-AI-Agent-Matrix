/**
 * 告警的**共享 SQL 片段常量**。
 *
 * 见 `alert-sql.ts` 的说明：ADR-0018 决策 14 第 49 条要求
 * `apps/api` 与 `apps/worker-alert` 的两套实现**共用同一套**片段常量。
 */

export {
  ALERT_COLUMNS,
  ALERT_EVENT_DEDUPE_SEPARATOR,
  ALERT_INSERT_COLUMNS,
  ALERT_RULE_COLUMNS,
  AUDIT_EVENT_COLUMNS,
  EVENT_OUTBOX_COLUMNS,
} from "./alert-sql";

/**
 * 告警与告警规则（V-07 / V-07b）。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `Alert` / `AlertRule` /
 * `AlertRuleUpsert` schema 与 `docs/platform/console-views.md` §9。
 *
 * ## 告警的确认是**幂等**的
 *
 * `POST /v1/alerts/{alert_id}/ack` 对已 `acked` 的实例再次确认**返回原状态**，
 * 且**不重复写审计**。但对终态 `resolved` 的告警确认会返回 `409`——
 * 控制台**不得**在已 `resolved` 的行上渲染"确认"按钮（那是一个注定失败的请求）。
 *
 * ## 指标字典来自**平台能力表**，不手抄
 *
 * 规则里的 `metric` 是**平台能力名**（`error_rate` / `p99_latency_ms` …），
 * 每个能力在平台里有**唯一一套** PromQL 语义（`docs/platform/alert-rules.md` §4）。
 * 这张表的代码真源在 `packages/alert`（`ALERT_CAPABILITIES`）——
 * 它同时被 `apps/api`（规则 CRUD）与 `apps/worker-alert`（评估循环）使用，
 * 三处共用一份实现才谈得上"同名能力在所有租户里是同一套语义"（C-29）。
 *
 * 所以控制台**直接引用那份表**，而不是在 `apps/console` 里抄一份：
 * 抄一份就多一个会漂移的地方，而漂移的代价是用户写出平台 Prometheus
 * 里不存在的 metric，规则永远不触发（正是 C-29 要防的事，规则 CV-25）。
 */
import {
  ALERT_CAPABILITIES,
  ALERT_CHANNELS,
  ALERT_METRICS,
  ALERT_OPERATORS,
  ALERT_SEVERITIES,
  ALERT_STATUSES,
  ALERT_TARGET_TYPES,
  type AlertCapability,
  type AlertChannel,
  type AlertMetric,
  type AlertOperator,
  type AlertSeverity,
  type AlertStatus,
  type AlertTargetType,
} from "@agentvisor/alert/domain";

import type { ApiClient } from "./client";
import type { Page } from "./page";

export {
  ALERT_CAPABILITIES,
  ALERT_CHANNELS,
  ALERT_METRICS,
  ALERT_OPERATORS,
  ALERT_SEVERITIES,
  ALERT_STATUSES,
  ALERT_TARGET_TYPES,
};
export type {
  AlertCapability,
  AlertChannel,
  AlertMetric,
  AlertOperator,
  AlertSeverity,
  AlertStatus,
  AlertTargetType,
};

/** 告警实例。 */
export interface Alert {
  readonly id: string;
  readonly rule_id: string;
  readonly target_type?: string;
  readonly target_id?: string;
  readonly severity: AlertSeverity;
  readonly status: AlertStatus;
  readonly message: string;
  /** 触发时的指标值。 */
  readonly metric_value?: number;
  readonly started_at: string;
  readonly resolved_at?: string;
  readonly ack_by?: string;
  readonly ack_at?: string;
}

export interface AlertListQuery {
  page?: number;
  page_size?: number;
  status?: AlertStatus;
  severity?: AlertSeverity;
  target_id?: string;
}

/** 告警规则。 */
export interface AlertRule {
  readonly id: string;
  readonly name: string;
  readonly target_type: AlertTargetType;
  /** 空表示全局（整个项目）。 */
  readonly target_id?: string;
  readonly metric: AlertMetric;
  readonly operator: AlertOperator;
  readonly threshold: number;
  readonly window_sec: number;
  readonly severity: AlertSeverity;
  readonly channels: readonly string[];
  /** 平台预置的 PromQL 表达式——**只读**（规则 CV-24）。 */
  readonly expr?: string;
  readonly enabled: boolean;
  readonly created_at: string;
}

/**
 * 规则写入体（openapi `AlertRuleUpsert`）。
 *
 * **没有 `expr`**：表达式由平台按 `metric` 预置（R-06 / R-07），
 * API 层以 `additionalProperties: false` 拒绝用户传入。
 */
export interface AlertRuleUpsert {
  readonly name: string;
  readonly target_type: AlertTargetType;
  readonly target_id?: string;
  readonly metric: AlertMetric;
  readonly operator: AlertOperator;
  readonly threshold: number;
  readonly window_sec: number;
  readonly severity: AlertSeverity;
  readonly channels?: readonly string[];
  readonly enabled?: boolean;
}

/** 告警规则列表的查询参数（契约只允许分页）。 */
export interface AlertRuleListQuery {
  page?: number;
  page_size?: number;
}

/** 删除规则的结果（被级联删除的告警实例数）。 */
export interface AlertRuleDeleteResult {
  readonly rule_id: string;
  readonly cascade: number;
}

/** 列出项目告警。 */
export async function listAlerts(
  client: ApiClient,
  projectId: string,
  query: AlertListQuery = {},
  signal?: AbortSignal,
): Promise<Page<Alert>> {
  return client.request<Page<Alert>>(`/v1/projects/${projectId}/alerts`, {
    query: { ...query },
    signal,
  });
}

/**
 * 确认一条告警。
 *
 * 端点是**全局**的（`/v1/alerts/{alert_id}/ack`，**不带** `project_id`）：
 * 服务端从告警反查 `project_id` 后做权限校验。
 */
export async function ackAlert(client: ApiClient, alertId: string): Promise<Alert> {
  return client.request<Alert>(`/v1/alerts/${alertId}/ack`, { method: "POST" });
}

/** 列出告警规则。 */
export async function listAlertRules(
  client: ApiClient,
  projectId: string,
  query: AlertRuleListQuery = {},
  signal?: AbortSignal,
): Promise<Page<AlertRule>> {
  return client.request<Page<AlertRule>>(`/v1/projects/${projectId}/alert-rules`, {
    query: { ...query },
    signal,
  });
}

/** 创建告警规则（`expr` 由平台预置，请求体里传会被 `10001` 拒掉）。 */
export async function createAlertRule(
  client: ApiClient,
  projectId: string,
  body: AlertRuleUpsert,
): Promise<AlertRule> {
  return client.request<AlertRule>(`/v1/projects/${projectId}/alert-rules`, {
    method: "POST",
    body,
  });
}

/** 更新告警规则（`expr` 随 `metric` / `window_sec` 重新预置）。 */
export async function updateAlertRule(
  client: ApiClient,
  projectId: string,
  ruleId: string,
  body: AlertRuleUpsert,
): Promise<AlertRule> {
  return client.request<AlertRule>(`/v1/projects/${projectId}/alert-rules/${ruleId}`, {
    method: "PATCH",
    body,
  });
}

/** 删除告警规则（告警实例随规则**级联删除**）。 */
export async function deleteAlertRule(
  client: ApiClient,
  projectId: string,
  ruleId: string,
): Promise<AlertRuleDeleteResult> {
  return client.request<AlertRuleDeleteResult>(`/v1/projects/${projectId}/alert-rules/${ruleId}`, {
    method: "DELETE",
  });
}

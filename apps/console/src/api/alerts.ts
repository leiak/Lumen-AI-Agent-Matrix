/**
 * 告警与告警规则（V-07 / V-07b）。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `Alert` / `AlertRule` schema 与
 * `docs/platform/console-views.md` §9。
 *
 * ## 告警的确认是**幂等**的
 *
 * `POST /v1/alerts/{alert_id}/ack` 对已 `acked` 的实例再次确认**返回原状态**，
 * 且**不重复写审计**。但对终态 `resolved` 的告警确认会返回 `409`——
 * 控制台**不得**在已 `resolved` 的行上渲染"确认"按钮（那是一个注定失败的请求）。
 */
import type { ApiClient } from "./client";
import type { Page } from "./page";

/** 告警严重级别（契约闭集）。 */
export type AlertSeverity = "info" | "warning" | "critical";

/** 告警状态（契约闭集）。 */
export type AlertStatus = "firing" | "resolved" | "acked";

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

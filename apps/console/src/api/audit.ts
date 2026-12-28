/**
 * 审计日志（V-08）。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `AuditEvent` schema 与
 * `docs/platform/console-views.md` §10。
 *
 * ## 这一页是**只读**的
 *
 * 规则 CV-26：审计页没有任何写操作入口。敏感字段的脱敏由**后端在写入时**完成，
 * 前端**不做**二次脱敏——两套规则不一致时，用户看到的"已脱敏"字段反而不可信。
 */
import type { ApiClient } from "./client";
import type { Page } from "./page";

/** 操作者类型（契约闭集）。 */
export type AuditActorType = "user" | "system" | "agent";

export interface AuditEvent {
  readonly id: string;
  readonly tenant_id?: string;
  /** 允许缺省：租户级事件（`project_id = NULL`）不经过本端点（CV-26a）。 */
  readonly project_id?: string;
  readonly actor_id: string;
  readonly actor_type: AuditActorType;
  /** 动作代码标识；取值域见 `docs/platform/audit-events.md` §5 的闭集。 */
  readonly action: string;
  readonly resource_type: string;
  readonly resource_id?: string;
  readonly trace_id?: string;
  readonly ip?: string;
  readonly user_agent?: string;
  /** 自由形状 → JSON 折叠树。 */
  readonly detail?: Record<string, unknown>;
  readonly created_at: string;
}

export interface AuditEventListQuery {
  page?: number;
  page_size?: number;
  action?: string;
  actor_id?: string;
  resource_type?: string;
  resource_id?: string;
  range_start?: string;
  range_end?: string;
}

/**
 * 列出项目的审计事件。
 *
 * 端点是**项目作用域**：只返回 `project_id = ctx.project_id` 的事件，
 * 租户级事件（`project_id = NULL`）**不在这里出现**（CV-26a）。
 */
export async function listAuditEvents(
  client: ApiClient,
  projectId: string,
  query: AuditEventListQuery = {},
  signal?: AbortSignal,
): Promise<Page<AuditEvent>> {
  return client.request<Page<AuditEvent>>(`/v1/projects/${projectId}/audit-events`, {
    query: { ...query },
    signal,
  });
}

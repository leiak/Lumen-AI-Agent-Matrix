/**
 * 项目概览（V-01）。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `Overview` schema 与
 * `docs/platform/console-views.md` §3。
 *
 * ## 为什么字段全是可选的
 *
 * `Overview` 的契约**没有 `required`**：没有数据时相关字段是**整体省略**，
 * 而不是出现一个 `null`（契约的 `description` 明写了这一点）。因此前端必须用
 * "键是否存在"判断缺失——**不能**用 `?? 0`，那会把"今天还没有调用"显示成
 * "今天 0 次调用"（CV-06）。
 *
 * ## 口径（CV-49）
 *
 * 九张卡共用**一个** UTC 自然日窗口，由服务端在同一个事务里算好。
 * `success_rate` 已经是**百分数**（0 ~ 100，两位小数），前端**不得**再乘 100，
 * 也**不得**按本地时区换算窗口。
 */
import type { ApiClient } from "./client";

/** Top 错误条目（具名对象：`code` + `count`，见 console-views §3.2）。 */
export interface TopError {
  readonly code: number;
  readonly count: number;
}

/** 项目概览的九项指标（`project_name` 走 H1，其余走指标卡）。 */
export interface Overview {
  /** 项目显示名；`display_name` 为空时回落 `name`，都没有时**省略**。 */
  readonly project_name?: string;
  /** 项目下的环境数。 */
  readonly environment_count?: number;
  /** 项目内**有部署**的智能体数（去重到智能体）。 */
  readonly agent_count?: number;
  /** 其中至少有一个部署 `runtime_status='online'` 的智能体数。 */
  readonly online_count?: number;
  /** 其中没有任何在线部署、且存在 `runtime_status='offline'` 的智能体数。 */
  readonly offline_count?: number;
  /** UTC 自然日内的调用数（**排除** `call_kind='debug'`）。 */
  readonly today_calls?: number;
  /** 百分数（0 ~ 100，两位小数）；同期没有调用时**省略**。 */
  readonly success_rate?: number;
  /** 同期 `duration_ms` 的 p99（毫秒）；没有样本时**省略**。 */
  readonly p99_latency_ms?: number;
  /** 未确认告警数（`alerts.status='firing'`）。 */
  readonly alert_count?: number;
  /** 同期失败调用按 `biz_code` 聚合的前 10 条（按次数降序）。 */
  readonly top_errors?: readonly TopError[];
}

/** 读取项目概览。 */
export async function getProjectOverview(
  client: ApiClient,
  projectId: string,
  signal?: AbortSignal,
): Promise<Overview> {
  return client.request<Overview>(`/v1/projects/${projectId}/overview`, { signal });
}

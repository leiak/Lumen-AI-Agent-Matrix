/**
 * 项目概览用例（`GET /v1/projects/{project_id}/overview`）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `getProjectOverview` 与 `Overview` schema；
 *   - `docs/contracts/api-index.md` §4 第 47 行（权限点 `project:overview_read`）；
 *   - `docs/platform/console-views.md` §3（V-01 项目概览页）；
 *   - `docs/engineering/observability-slo.md` SLI-01 / SLI-02；
 *   - `docs/conflict-ledger.md` C-143。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器（ES-10 / ES-11 / ES-12）。
 *
 * ## 九张指标卡的口径（全部在这里定死）
 *
 * | 字段                | 口径                                                                 |
 * | ------------------- | -------------------------------------------------------------------- |
 * | `project_name`      | `projects.display_name`，为空回落 `projects.name`                     |
 * | `environment_count` | 项目下的环境数                                                        |
 * | `agent_count`       | 项目内**有部署**的智能体数（去重到智能体）                            |
 * | `online_count`      | 其中**至少有一个部署** `runtime_status='online'` 的智能体数           |
 * | `offline_count`     | 其中**没有任何在线部署**、且**存在** `runtime_status='offline'` 的智能体数 |
 * | `today_calls`       | UTC 自然日内的调用数（**排除** `call_kind='debug'`）                    |
 * | `success_rate`      | 同期调用中 `result='success'` 的占比，**百分数**（0~100，两位小数）     |
 * | `p99_latency_ms`    | 同期 `duration_ms` 的 p99（整数毫秒）                                  |
 * | `alert_count`       | 未确认告警数（`alerts.status='firing'`）                               |
 * | `top_errors[]`      | 同期失败调用按 `biz_code` 聚合的前 N 条（按次数降序）                   |
 *
 * ## 三个容易踩的坑
 *
 * ① **在线 / 离线与智能体数同底**。
 *    `online_count` / `offline_count` 计的是**智能体**，不是部署——
 *    否则「在线占比 = online_count / agent_count」会把部署条数当分母，
 *    一个智能体部署三份就变成 300%（console-views §13.5）。
 *
 * ② **0 与缺失必须可区分**（CV-06）。
 *    没有调用时 `success_rate` **不返回**（缺省），而不是返回 `0`——
 *    「成功率 0%」和「今天还没有调用」是两件事，
 *    前端要把前者标红、后者标灰（console-views §2.4）。
 *
 * ③ **调试调用不进概览**（C-60 / SLI-R-03）。
 *    `call_kind='debug'` 的探针既不计入今日调用数，也不进成功率与 P99——
 *    否则运维点几次调试就能把成功率按下去。
 *
 * ## 为什么「今日」是 UTC 自然日
 *
 * 平台**没有**用户时区概念（`project_members` 里没有时区字段），
 * 而「今日」必须有一个**确定**的边界，否则同一份数据在不同时刻读出来不一样。
 * 取 UTC 自然日零点：跨时区看到的是同一个数字，可复现、可对账。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  ProjectOverviewErrorCount,
  ProjectOverviewRepository,
} from "./project-overview.repository";

/** 概览视图（openapi `Overview`）。 */
export interface ProjectOverviewView {
  readonly project_name?: string;
  readonly environment_count: number;
  readonly agent_count: number;
  readonly online_count: number;
  readonly offline_count: number;
  readonly today_calls: number;
  /** 百分数（0~100，两位小数）；**没有调用时不返回**。 */
  readonly success_rate?: number;
  /** 整数毫秒；**没有样本时不返回**。 */
  readonly p99_latency_ms?: number;
  readonly alert_count: number;
  readonly top_errors: readonly ProjectOverviewErrorCount[];
}

/**
 * 取 UTC 自然日的零点（ISO 8601）。
 *
 * 用**调用方传入的时刻**而不是 `new Date()`，是为了让这个函数可测——
 * 测试固定一个时刻，就能断言窗口边界。
 */
export function utcDayStart(now: Date): string {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
  ).toISOString();
}

/** 比例 → 百分数（两位小数）。`null` 保持 `null`（**没有调用**）。 */
function toPercentage(ratio: string | null): number | undefined {
  if (ratio === null) {
    return undefined;
  }
  const value = Number(ratio);
  if (!Number.isFinite(value)) {
    return undefined;
  }
  return Math.round(value * 100 * 100) / 100;
}

/** 项目概览用例。 */
export class GetProjectOverviewUseCase {
  constructor(
    private readonly repository: ProjectOverviewRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async execute(ctx: RequestContext): Promise<ProjectOverviewView> {
    const snapshot = await this.repository.load(ctx, ctx.project_id, utcDayStart(this.now()));

    return {
      project_name: snapshot.project_name ?? undefined,
      environment_count: snapshot.environment_count,
      agent_count: snapshot.agent_count,
      online_count: snapshot.online_count,
      offline_count: snapshot.offline_count,
      today_calls: snapshot.today_calls,
      success_rate: toPercentage(snapshot.success_rate),
      p99_latency_ms:
        snapshot.p99_latency_ms === null ? undefined : Math.round(snapshot.p99_latency_ms),
      alert_count: snapshot.alert_count,
      top_errors: snapshot.top_errors,
    };
  }
}

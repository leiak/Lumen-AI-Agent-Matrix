/**
 * 项目概览读模型的**端口**（`GET /v1/projects/{project_id}/overview`）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `getProjectOverview` 与 `Overview` schema；
 *   - `docs/contracts/api-index.md` §4 第 47 行（权限点 `project:overview_read`）；
 *   - `docs/platform/console-views.md` §3（V-01 项目概览页；CV-06 / CV-08）；
 *   - `docs/engineering/observability-slo.md` SLI-01 / SLI-02（成功率与 P99 的口径）；
 *   - `docs/conflict-ledger.md` C-143（概览口径的裁决）。
 *
 * ## 为什么是**一个**方法而不是六个
 *
 * 概览页的九张指标卡必须来自**同一个时间点**的读数。
 * 拆成六个端口方法、六个事务，就会得到六个时间点的快照——
 * 「今日调用数 128」与「成功率 99.2%」可能来自不同时刻，
 * 而页面不会告诉用户它们不是同一时刻的。
 * 所以这里用**一个**方法，在**一个**事务里把六组聚合一次性读出来。
 *
 * ## 口径分工
 *
 * 端口负责**取数与聚合**（SQL 侧），用例层负责**换算与呈现**
 * （比例 → 百分比、缺省 vs 零）。这样"0~1 还是 0~100"这种单位问题
 * 只有一个地方定义（用例层），而 SQL 只负责忠实地产出分子分母。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 一个错误码的出现次数。 */
export interface ProjectOverviewErrorCount {
  readonly code: number;
  readonly count: number;
}

/**
 * 概览快照（一次事务里的读数）。
 *
 * `success_rate` 是**比例**（0~1），不是百分数——
 * 单位换算由用例层做（见 `project-overview.usecase.ts`）。
 * 分母为 0 时是 `null`（**没有调用**），不是 `0`（**全都失败**）。
 */
export interface ProjectOverviewSnapshot {
  readonly project_name: string | null;
  readonly environment_count: number;
  readonly agent_count: number;
  readonly online_count: number;
  readonly offline_count: number;
  readonly today_calls: number;
  readonly success_rate: string | null;
  readonly p99_latency_ms: number | null;
  readonly alert_count: number;
  readonly top_errors: readonly ProjectOverviewErrorCount[];
}

/** 项目概览读模型端口。 */
export interface ProjectOverviewRepository {
  /**
   * 一次性读出概览所需的全部聚合。
   *
   * @param windowStart 统计窗口起点（ISO 8601，UTC 自然日零点，由用例层给定）。
   */
  load(
    ctx: RequestContext,
    projectId: string,
    windowStart: string,
  ): Promise<ProjectOverviewSnapshot>;
}

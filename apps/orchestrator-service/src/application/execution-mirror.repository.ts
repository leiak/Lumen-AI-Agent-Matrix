/**
 * 执行态镜像（`orchestration_executions`）的**回写端口**（Port）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §7（执行态镜像的字段与
 * `node_states[]` 的形状）、§8.2（`run` 只提交不等待）。
 *
 * ## 谁建行、谁回写
 *
 *   - `apps/api` 在**提交时**建行（`status='running'`、`node_states='[]'`）——
 *     因为 `run` 的响应里就要带 `execution_id`（§8.2），行必须先在；
 *   - `apps/orchestrator-service` 在**执行时**回写节点态与终态。
 *
 * 两个进程写同一张表，所以**并发是可能的**：worker 结束得极快时，
 * 它的终态回写可能先于 api 的建行到达。建行那边走的是
 * `ON CONFLICT DO NOTHING` 语义的 upsert（先到者胜出），
 * 而 worker 这边**只更新、不插入**——行不存在说明提交还没落库，
 * 此时节点态无处可写，**静默跳过**（下一次回写会补上）。
 *
 * **唯一的例外是子编排**：子工作流没有 api 提交这一步（是父编排的 worker
 * 发起），因此子执行的镜像行由 worker 用 {@link begin} 建。
 *
 * ## `begin` 是**幂等确保存在**，不是"抢占建行"
 *
 * 顶层执行的镜像行**通常**由 api 建（先到者胜出）；worker 的 `begin` 走
 * `ON CONFLICT DO NOTHING` 语义的 upsert——**不覆盖**任何已有列。
 * 于是三种情形都收敛到同一张行：
 *
 *   - api 先建 → worker 的 `begin` 是空操作；
 *   - worker 先建（竞态）→ api 的 upsert 是空操作，两边写的
 *     `temporal_run_id` / `trace_id` / `inputs` **完全相同**（都来自同一份
 *     工作流入参），谁先谁后不影响行内容；
 *   - 子编排 → 只有 worker 建。
 *
 * 之所以让 worker 也走这条路（而不是"顶层一律不建"），是为了让**顶层与子编排
 * 走同一条代码路径**——否则"子编排有行、顶层没行"的分叉会成为一类
 * 只在子编排场景下出现的怪问题。
 *
 * ## 为什么回写是**按 node_id 覆盖**而不是**追加**
 *
 * `node_states` 是一个 JSONB 数组，每个元素按 `node_id` 唯一。
 * 追加会让同一个节点出现多条（每次回写一条），控制台渲染就会看到
 * 同一个节点的历史轨迹，而不是**当前**状态。所以每次回写都带上
 * **全量**节点态，按 `node_id` 覆盖。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { OrchestrationExecutionStatus, OrchestrationNodeState } from "../domain/execution";

/**
 * 执行态与节点态的**真源**在领域层（`../domain/execution`）。
 *
 * 这里**再导出**一次，是为了让"镜像端口的形状"在这一层就能被 import 到，
 * 而调用方不必知道形状住在哪一层——它属于**契约**，不属于某个层。
 *
 * （曾经这里自己写了一份 `OrchestrationNodeStateView`，
 * 领域层又有一份 `OrchestrationNodeState`——三处拷贝的漂移是静默的，
 * TS 的结构化类型不会报这种错。）
 */
export type { OrchestrationExecutionStatus, OrchestrationNodeState };

/**
 * 节点态的**别名**（保留旧名，避免打断既有 import）。
 *
 * 与领域层的 `OrchestrationNodeState` 是**同一个**类型。
 */
export type OrchestrationNodeStateView = OrchestrationNodeState;

/**
 * **建行**载荷。
 *
 * 顶层执行的镜像行由 `apps/api` 在提交时建好（§8.2 的 `execution_id` 要在响应里）；
 * 子编排没有 api 提交这一步——是**父编排的 worker** 发起子工作流，
 * 因此子执行的镜像行由 worker 建。两边走**同一条**幂等 upsert。
 */
export interface OrchestrationExecutionBegin {
  readonly execution_id: string;
  readonly orchestration_id: string;
  readonly temporal_run_id: string;
  readonly trace_id: string;
  readonly inputs: Record<string, unknown>;
  readonly started_at: string;
}

/** 终态回写的载荷。 */
export interface OrchestrationExecutionFinish {
  readonly execution_id: string;
  readonly orchestration_id: string;
  readonly status: OrchestrationExecutionStatus;
  readonly outputs?: Record<string, unknown>;
  readonly error_code?: number;
  readonly error_message?: string;
  readonly node_states: readonly OrchestrationNodeStateView[];
  readonly finished_at: string;
}

/** 执行态镜像的回写端口。 */
export interface OrchestrationExecutionMirrorRepository {
  /**
   * **幂等确保**镜像行存在。
   *
   * 顶层执行的镜像行通常由 api 建（先到者胜出）；子执行的镜像行只有
   * worker 能建。走 `ON CONFLICT DO NOTHING` 语义的 upsert——
   * **不覆盖**任何已有列，因此谁先谁后，行内容都一样。
   */
  begin(ctx: RequestContext, input: OrchestrationExecutionBegin): Promise<void>;

  /**
   * 回写节点态（**全量覆盖**，按 `node_id` 匹配）。
   *
   * @returns 镜像行不存在时返回 `false`（提交还没落库，本次回写**跳过**）。
   */
  writeNodeStates(
    ctx: RequestContext,
    executionId: string,
    states: readonly OrchestrationNodeStateView[],
  ): Promise<boolean>;

  /**
   * 落终态：状态、输出、错误、结束时间，并同步编排行的
   * `last_execution_id` / `last_execution_status`。
   */
  finish(ctx: RequestContext, input: OrchestrationExecutionFinish): Promise<boolean>;
}

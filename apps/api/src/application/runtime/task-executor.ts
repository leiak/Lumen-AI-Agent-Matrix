/**
 * 任务执行的**端口**。
 *
 * 契约依据：
 *   - `docs/contracts/stream-async.md` §7（24 小时上限）、§9.1（任务状态表）；
 *   - `docs/engineering/deployment-topology.md` §1（本地由 api 进程内的轮询器
 *     执行任务，生产由 `worker-task` 承担）。
 *
 * ## 为什么把执行器抽象成端口
 *
 * 轮询器只关心"把一个 pending 任务跑完"这一件事，它**不该**依赖执行器的
 * 具体实现——否则测试轮询器就得把整个出向调用链搭起来（仓储 + 凭证 + HTTP
 * 客户端 + 调用记录）。
 *
 * 端口让两件事各自可测：轮询器的**编排**（枚举租户 → 取任务 → 逐个执行）
 * 与执行器的**语义**（选路 → 调用 → 归一化 → 落记录）互不牵连。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { TaskStatus } from "../../domain/runtime/task-lifecycle";

/** 一次任务执行的结果。 */
export interface TaskExecutionOutcome {
  /** 任务最终状态。 */
  readonly status: TaskStatus;
  /** 本次是否真的执行了（终态任务、乐观锁未命中都返回 `false`）。 */
  readonly executed: boolean;
  /** 本次产生的调用记录 ID（未执行时为 `undefined`）。 */
  readonly call_id: string | undefined;
}

/** 任务执行端口。 */
export interface TaskExecutor {
  /**
   * 执行一个任务。
   *
   * @throws PlatformError `30012`（任务不存在）。
   */
  execute(ctx: RequestContext, taskId: string): Promise<TaskExecutionOutcome>;
}

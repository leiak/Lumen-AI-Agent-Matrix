/**
 * 任务投递：把 `pending` 的任务交给执行器。
 *
 * 契约依据：
 *   - `docs/contracts/stream-async.md` §10.1（受理体恒为
 *     `{task_id, status, poll_url}`）、§7（24 小时上限兜底）；
 *   - `docs/engineering/deployment-topology.md` §1。
 *
 * ## 为什么投递**不允许抛错**
 *
 * 受理（`options.async=true`）已经给调用方返回了 `task_id`——那是一次
 * **已经受理**的请求，任务行也已经在库里了。此时把投递失败变成 5xx，
 * 调用方会看到"请求失败"，却留下一条永远不会被执行的 `pending` 任务。
 *
 * 契约要求的是：投递失败让任务**停在 `pending`**，由 24 小时上限兜底
 * （I-14）。所以这里的 `dispatch` 永远 resolve，绝不 reject。
 *
 * ## 投递做什么
 *
 * 本地部署里任务由 **api 进程内**的轮询器执行（部署拓扑 §1），所以投递
 * 只是**唤醒**轮询器——让它立刻看一眼，而不是等下一轮。
 *
 * 生产环境由 `worker-task` 独立 Deployment 消费，投放目标换成消息队列；
 * 那时本类换成队列实现即可，用例层不受影响（端口不变）。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { TaskDispatcher } from "./task.repository";

/**
 * 唤醒信号端口。
 *
 * 抽象成端口是为了让应用层不依赖具体的调度器实现——
 * 调度器住在基础设施层（持有定时器），应用层只管"喊一嗓子"。
 */
export interface TaskWakeup {
  /** 唤醒执行器（**不阻塞**、**不抛错**）。 */
  wake(): void;
}

/** 基于轮询器的任务投递器。 */
export class PollingTaskDispatcher implements TaskDispatcher {
  constructor(private readonly wakeup: TaskWakeup) {}

  /**
   * 投递任务执行。
   *
   * 永远 resolve——见文件头的"为什么投递不允许抛错"。
   *
   * **端口是异步的，实现是同步的**：端口保留 `Promise<void>` 是为了将来
   * 换成队列投递（发布消息是真异步的）时用例层一行都不用改；而本实现
   * 的唤醒动作本身就是同步的——`wake()` 只"喊一嗓子"，真正跑的是轮询器
   * 自己的定时器。所以这里显式返回**已完成**的 Promise，而不是用
   * `async` 包一层空壳（空壳 async 会被 `require-await` 判为无意义）。
   */
  dispatch(_ctx: RequestContext, _taskId: string): Promise<void> {
    try {
      this.wakeup.wake();
    } catch {
      // 唤醒失败不影响受理结果：任务停在 `pending`，下一轮轮询会捡起来。
    }
    return Promise.resolve();
  }
}

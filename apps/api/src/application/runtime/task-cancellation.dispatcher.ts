/**
 * 任务取消的**传导**：把平台的取消动作通知到智能体。
 *
 * 契约依据：
 *   - `docs/contracts/stream-async.md` §6.1（取消幂等）、§6.2（**取消失败
 *     只告警不阻断**：平台侧任务照样置 `canceled`，`cancel_failed` 置 `true`）；
 *   - `docs/conflict-ledger.md` C-42（取消要传导到智能体，失败仅告警）。
 *
 * ## 为什么取消失败**不能**抛错
 *
 * 取消的语义是"平台不再等这个任务了"。如果因为上游没响应就让取消整个失败，
 * 就会出现"平台认为任务还在跑、上游其实已经停了"的状态分裂——
 * 而智能体那边一旦停不下来，它会一直烧配额。
 *
 * 所以这里的契约是：**尽力而为，返回布尔值**。调用方（`CancelTaskUseCase`）
 * 拿到 `false` 就把 `cancel_failed` 置 `true`，让运维知道"这次取消没传到"。
 *
 * ## 取消投给**哪个**部署
 *
 * 用任务里记下的 `deployment_id`——**受理时选中的那一个**（C-109）。
 * 取消一个"当时被路由到 A 部署"的任务，必须通知 A；
 * 重新灰度再取消会通知错对象。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { AgentInvocationService } from "@agentvisor/agent-runtime";
import type {
  TaskCancellationDispatcher,
  TaskRepository,
} from "@agentvisor/task-runtime/application";

/** 通过智能体传导取消的投递器。 */
export class AgentTaskCancellationDispatcher implements TaskCancellationDispatcher {
  constructor(
    private readonly tasks: TaskRepository,
    private readonly invocation: AgentInvocationService,
  ) {}

  /**
   * 通知上游取消。
   *
   * @returns `true` = 取消已投递；`false` = 投递失败（**不抛错**，调用方记
   *   `cancel_failed`）。
   */
  async cancel(ctx: RequestContext, taskId: string): Promise<boolean> {
    try {
      const task = await this.tasks.findById(ctx, taskId);
      if (task === null) {
        return false;
      }

      // 受理时选中的部署就是这次任务的目标（C-109）：不重新灰度。
      const resolved = await this.invocation.resolveDeployment(
        ctx,
        task.deployment_id,
        task.capability,
      );

      return await this.invocation.cancel(ctx, resolved, taskId);
    } catch {
      // 解析失败、上游不可达、上游拒绝——全都是"没传出去"。
      return false;
    }
  }
}

/**
 * 审批的**登记簿**（workflow 侧）。
 *
 * 契约依据：`docs/contracts/orchestration.md` §2.4（`human_approval` 节点）。
 *
 * ## 它解决的是**一个真实的竞态**
 *
 * 审批是**异步**的：人点"同意"的那一刻，编排可能**还没走到**审批节点——
 * worker 刚起来、前面几个 `agent` 节点还在跑，人已经在控制台点了同意。
 *
 * Temporal 的信号机制本身**不丢**信号（没注册处理器时会缓冲），
 * 但我们的处理器是**按 `node_id` 找等待者**的：
 * 信号到达时那个节点还没登记等待者，处理器就会"扑空"。
 *
 * 所以这里分两处存：
 *
 *   - `waiters`——节点**正在等**（已登记的等待者）；
 *   - `pending`——信号**先到了**、节点还没到（暂存）。
 *
 * 节点来取的时候先看 `pending`：先到的批准**不会**因为"节点还没跑"而丢失。
 *
 * ## 为什么不用 `Map` 直接了事
 *
 * 因为"取"和"存"不是同一时刻：信号存进去的时候，节点可能还没到。
 * 一份"信号"必须能跨越这个时间差。
 */

import { withTimeout } from "./workflow-support";
import type { OrchestrationApprovalSignal } from "./workflow-types";

/** 审批登记簿（一次执行一个实例）。 */
export class ApprovalRegistry {
  /** 正在等待的节点 → 唤醒回调。 */
  private readonly waiters = new Map<string, (approved: boolean) => void>();

  /** 先到的审批结论（节点还没到的时候暂存）。 */
  private readonly pending = new Map<string, boolean>();

  /**
   * 投递一个审批信号。
   *
   * 节点**正在等** → 立刻唤醒它；
   * 节点**还没到** → 暂存，等节点来取。
   */
  deliver(payload: OrchestrationApprovalSignal): void {
    const waiter = this.waiters.get(payload.node_id);
    if (waiter !== undefined) {
      this.waiters.delete(payload.node_id);
      waiter(payload.approved);
      return;
    }
    this.pending.set(payload.node_id, payload.approved);
  }

  /**
   * 等一个节点的审批结论。
   *
   * @param nodeId 节点 id。
   * @param timeoutMs 等待超时（毫秒）；`undefined` 表示**无限等**
   *   （DSL 的 `approval_timeout_ms` 缺省时）。
   * @returns 是否批准。
   * @throws OrchestrationTimeoutError 等待超时（由调用方翻译成 `30017`）。
   */
  async wait(nodeId: string, timeoutMs: number | undefined): Promise<boolean> {
    const already = this.pending.get(nodeId);
    if (already !== undefined) {
      this.pending.delete(nodeId);
      return already;
    }
    const waiter = new Promise<boolean>((resolve) => {
      this.waiters.set(nodeId, resolve);
    });
    try {
      return timeoutMs === undefined ? await waiter : await withTimeout(waiter, timeoutMs);
    } finally {
      // 无论等成什么样，这个节点的登记簿都要清干净：
      // 迟到的重复信号不该污染下一次同名节点的等待。
      this.waiters.delete(nodeId);
      this.pending.delete(nodeId);
    }
  }
}

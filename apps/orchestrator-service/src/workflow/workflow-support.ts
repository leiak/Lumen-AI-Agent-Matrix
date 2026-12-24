/**
 * workflow 侧的**通用小工具**（纯函数 + 一个超时包装）。
 *
 * 这些东西住在 workflow **模块**里而不是领域层，原因有二：
 *
 *   ① `sleep` / `CancellationScope` 是 **Temporal 的 API**——领域层是纯 TS
 *      （ES-10），不该认识引擎；
 *   ② 它们是**确定性**的：workflow 沙箱把 `Date` 换成引擎的逻辑时钟，
 *      定时器走的是引擎事件而不是真实时间，所以重放一致。
 *
 * 契约依据：`docs/contracts/orchestration.md` §2.9（节点 `timeout_ms`、
 * 节点 `retry` 的四个参数与 `retry_on`）、§8.4（`30017` 节点超时）。
 */

import { CancellationScope, sleep } from "@temporalio/workflow";
import { ERROR_CODE_META } from "@agentvisor/protocol";

/**
 * 超时的**哨兵异常**。
 *
 * 用专属类型而不是普通 `Error`：调用方要区分"超时"（→ `30017`）与
 * "别的什么炸了"（→ `50001`）——两者的错误码不一样。
 */
export class OrchestrationTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`超时（${timeoutMs} 毫秒）`);
    this.name = "OrchestrationTimeoutError";
  }
}

/**
 * 给一段工作加一个超时。
 *
 * ## 为什么超时侧是**引擎定时器**
 *
 * 超时必须由引擎计时：workflow 沙箱里的真实时间是冻结的，
 * 用 `Date.now()` 做的比较在重放时不会重现。
 *
 * ## 为什么用 `CancellationScope`
 *
 * 超时后要**取消**那个定时器——否则一个 7 天的延时节点在超时后，
 * 引擎历史里仍留着一个待触发的定时器。`CancellationScope.cancel()`
 * 就是干这件事的：它把定时器从引擎的待办里摘掉。
 *
 * @param work 被约束的工作（**不**受取消影响——它多半是别的节点在等）。
 * @param timeoutMs 超时毫秒数。
 * @throws OrchestrationTimeoutError 超时到达时。
 */
export async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  const scope = new CancellationScope();
  try {
    const timer = scope
      .run(() => sleep(timeoutMs))
      .then(() => {
        throw new OrchestrationTimeoutError(timeoutMs);
      });
    // 工作先完成时定时器会被取消——那次拒绝必须有人接住，
    // 否则它会变成一个"未处理的拒绝"，把整个 workflow 拖垮。
    timer.catch(() => undefined);
    return await Promise.race([work, timer]);
  } finally {
    scope.cancel();
  }
}

/**
 * 节点重试次数的**归一化**。
 *
 * 契约 §2.9：`max_attempts` 取值 1~10，缺省 1（**不重试**）。
 * 越界的值按契约上限收敛——DSL 是**用户写的**，不能让它把 worker 打挂。
 */
export function readMaxAttempts(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return 1;
  }
  return Math.min(Math.max(Math.trunc(value), 1), 10);
}

/**
 * 退避间隔的**归一化**。
 *
 * 契约 §2.9：`backoff_ms` 0~600000（缺省 1000）、`backoff_multiplier` 1~10
 * （缺省 2）、`max_backoff_ms` 0~3600000（缺省不限）。
 */
export function readBackoffMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return 1000;
  }
  return Math.min(Math.max(value, 0), 600_000);
}

/** 退避倍数的**归一化**（1~10，缺省 2）。 */
export function readBackoffMultiplier(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return 2;
  }
  return Math.min(Math.max(value, 1), 10);
}

/**
 * 退避上限的**归一化**。
 *
 * @returns 上限毫秒数；`undefined` 表示**不限**。
 */
export function readMaxBackoffMs(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.min(Math.max(value, 0), 3_600_000);
}

/**
 * 下一次的退避间隔。
 *
 * `current × multiplier`，再被 `maxBackoffMs` 截断。
 */
export function nextBackoffMs(
  current: number,
  multiplier: number,
  maxBackoffMs: number | undefined,
): number {
  const next = Math.round(current * multiplier);
  return maxBackoffMs === undefined ? next : Math.min(next, maxBackoffMs);
}

/**
 * 这个错误码**该不该重试**。
 *
 * 契约 §2.9：`retry_on` 是**错误码白名单**；
 * **空数组表示"只重试 `retryable=true` 的码"**。
 *
 * 白名单优先于元数据：用户显式列出的码就是他要重试的，
 * 哪怕那个码在真源里标着 `retryable: false`
 * （比如上游明确说了"这一类可以再试一次"）。
 */
export function isRetryableCode(
  code: number | undefined,
  retryOn: readonly number[] | undefined,
): boolean {
  if (code === undefined) {
    return false;
  }
  if (retryOn !== undefined && retryOn.length > 0) {
    return retryOn.includes(code);
  }
  return ERROR_CODE_META[code]?.retryable === true;
}

/** 把异常转成一句人能看懂的描述（**不含**堆栈与敏感信息）。 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

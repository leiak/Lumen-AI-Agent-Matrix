/**
 * 告警引擎的**并发**与**超时**两个小原语。
 *
 * **契约依据**：
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     「负面 / 代价」第 1 条（每轮评估都要打指标后端，规则多时需要限流）与
 *     决策 5 的脚注（alternation 分批）。
 *   - `docs/operations/config-env.md` 的 `ALERT_QUERY_MAX_CONCURRENCY` /
 *     `ALERT_QUERY_TIMEOUT_MS`。
 */

/** 一批任务的执行结果（**不**用 `Promise.all`——它会在第一个失败时立刻抛出）。 */
export type SettledOutcome<T> =
  | { readonly status: "fulfilled"; readonly value: T }
  | { readonly status: "rejected"; readonly reason: string };

/**
 * 有界并发地跑一批任务。
 *
 * ## 为什么不用 `Promise.all`
 *
 * `Promise.all` 在**第一个**失败时立刻 reject——但其余任务**仍在飞**。
 * 那意味着：一条规则里有 5 个批次，第 1 个批次失败时另外 4 个查询还在打后端，
 * 而它们的失败会被静默丢弃（`unhandledRejection`）。这里要的是
 * "**全部跑完，然后看有没有失败**"——`Promise.allSettled` 的语义。
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<readonly SettledOutcome<R>[]> {
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error(`并发上限必须是正整数，收到：${String(limit)}`);
  }
  if (items.length === 0) {
    return [];
  }

  const results: SettledOutcome<R>[] = new Array<SettledOutcome<R>>(items.length);
  let cursor = 0;

  const runner = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) {
        return;
      }
      const item = items[index] as T;
      try {
        results[index] = { status: "fulfilled", value: await worker(item) };
      } catch (error) {
        results[index] = { status: "rejected", reason: describeError(error) };
      }
    }
  };

  const workers: Promise<void>[] = [];
  const workerCount = Math.min(limit, items.length);
  for (let index = 0; index < workerCount; index += 1) {
    workers.push(runner());
  }
  await Promise.all(workers);
  return results;
}

/**
 * 给一个 Promise 加超时。
 *
 * 超时**不取消**底层请求（我们没有通用的取消协议），但它保证
 * "**这一轮**不会因为一个卡死的后端而无限期挂住"——
 * 挂住意味着这一轮永远不结束，后面的租户永远轮不到（R-45 的隔离会被架空）。
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`超时必须是正整数毫秒，收到：${String(timeoutMs)}`);
  }

  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/** 把异常压成一句人类可读的话（不泄漏堆栈与敏感信息）。 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

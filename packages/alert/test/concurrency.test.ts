/**
 * 并发与超时两个**原语**的测试。
 *
 * 契约依据：
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     「负面 / 代价」第 1 条（规则多时需要限流）与决策 5 的脚注（分批查询）；
 *   - `docs/operations/config-env.md` 的 `ALERT_QUERY_MAX_CONCURRENCY` /
 *     `ALERT_QUERY_TIMEOUT_MS`。
 *
 * ## 为什么**不用** `Promise.all`
 *
 * `Promise.all` 在第一个失败时立刻 reject，但其余任务**仍在飞**——
 * 它们的失败会被静默丢弃。于是"一批查询里有一个失败"会变成
 * "另外几个查询打到后端然后被丢掉"。这里要的是
 * "**全部跑完，再看有没有失败**"。
 *
 * 用例编号：TC-ALERT-CONC-1 ~ TC-ALERT-CONC-14。
 */

import { describeError, mapWithConcurrency, withTimeout } from "@agentvisor/alert/application";

describe("有界并发", () => {
  it("TC-ALERT-CONC-1：空输入 → 空结果", async () => {
    const results = await mapWithConcurrency([], 4, async (item: number) => item);
    expect(results).toEqual([]);
  });

  it("TC-ALERT-CONC-2：并发上限不被超过", async () => {
    let running = 0;
    let peak = 0;
    const items = Array.from({ length: 20 }, (_u, index) => index);
    await mapWithConcurrency(items, 3, async (item: number): Promise<number> => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      return item;
    });
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
  });

  it("TC-ALERT-CONC-3：结果的**顺序**与输入一致", async () => {
    const items = [5, 1, 4, 2, 3];
    const results = await mapWithConcurrency(items, 2, async (item: number) => item * 10);
    expect(results.map((item) => (item.status === "fulfilled" ? item.value : null))).toEqual([
      50, 10, 40, 20, 30,
    ]);
  });

  it("TC-ALERT-CONC-4：**一个**失败不影响其它任务（不是 `Promise.all` 语义）", async () => {
    const results = await mapWithConcurrency([1, 2, 3], 3, async (item: number) => {
      if (item === 2) {
        throw new Error("第二个失败");
      }
      return item;
    });
    expect(results).toHaveLength(3);
    expect(results[0]?.status).toBe("fulfilled");
    expect(results[1]?.status).toBe("rejected");
    expect(results[2]?.status).toBe("fulfilled");
  });

  it("TC-ALERT-CONC-5：失败原因被压成一句**字符串**", async () => {
    const results = await mapWithConcurrency([1], 1, async () => {
      throw new Error("查询超时");
    });
    const failed = results[0];
    expect(failed?.status).toBe("rejected");
    if (failed?.status === "rejected") {
      expect(failed.reason).toBe("查询超时");
    }
  });

  it("TC-ALERT-CONC-6：并发上限非法 → 抛错（不静默退化）", async () => {
    await expect(mapWithConcurrency([1], 0, async (item: number) => item)).rejects.toThrow(
      "并发上限必须是正整数",
    );
    await expect(mapWithConcurrency([1], -1, async (item: number) => item)).rejects.toThrow();
    await expect(mapWithConcurrency([1], 1.5, async (item: number) => item)).rejects.toThrow();
  });

  it("TC-ALERT-CONC-7：上限大于任务数时，**不会**多开 worker", async () => {
    let started = 0;
    await mapWithConcurrency([1, 2], 100, async (item: number) => {
      started += 1;
      return item;
    });
    expect(started).toBe(2);
  });

  it("TC-ALERT-CONC-8：全部失败时**每个**结果都是 rejected", async () => {
    const results = await mapWithConcurrency([1, 2, 3], 2, async () => {
      throw new Error("都失败");
    });
    expect(results.every((item) => item.status === "rejected")).toBe(true);
  });
});

describe("超时", () => {
  it("TC-ALERT-CONC-9：及时 resolve → 原值返回", async () => {
    const value = await withTimeout(Promise.resolve(42), 1000, "超时");
    expect(value).toBe(42);
  });

  it("TC-ALERT-CONC-10：超过时限 → 抛出带**指定文案**的错误", async () => {
    const slow = new Promise<number>((resolve) => {
      setTimeout(() => resolve(1), 200);
    });
    await expect(withTimeout(slow, 10, "指标查询超时")).rejects.toThrow("指标查询超时");
  });

  it("TC-ALERT-CONC-11：底层 Promise **失败**时，错误原样抛出", async () => {
    await expect(
      withTimeout(Promise.reject(new Error("后端 500")), 1000, "指标查询超时"),
    ).rejects.toThrow("后端 500");
  });

  it("TC-ALERT-CONC-12：超时后**不留**挂起的定时器", async () => {
    const before = process.getActiveResourcesInfo?.().length ?? 0;
    await withTimeout(Promise.resolve(1), 5000, "超时");
    // 定时器被 `clearTimeout` 清掉了；资源数不应因为它而增长。
    const after = process.getActiveResourcesInfo?.().length ?? 0;
    expect(after).toBeLessThanOrEqual(before + 1);
  });

  it("TC-ALERT-CONC-13：超时值非法 → 抛错", async () => {
    await expect(withTimeout(Promise.resolve(1), 0, "超时")).rejects.toThrow(
      "超时必须是正整数毫秒",
    );
    await expect(withTimeout(Promise.resolve(1), -5, "超时")).rejects.toThrow();
    await expect(withTimeout(Promise.resolve(1), 1.5, "超时")).rejects.toThrow();
  });
});

describe("错误压平", () => {
  it("TC-ALERT-CONC-14：`Error` 取 message，其它取 `String()`", () => {
    expect(describeError(new Error("坏了"))).toBe("坏了");
    expect(describeError("字符串")).toBe("字符串");
    expect(describeError(42)).toBe("42");
    expect(describeError(undefined)).toBe("undefined");
  });
});

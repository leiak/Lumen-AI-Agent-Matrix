/**
 * 任务轮询调度器的测试。
 *
 * 覆盖的契约：
 *   - `docs/engineering/deployment-topology.md` §1（本地由 api 进程内的轮询器
 *     执行异步任务；节奏与 `worker-health` 的周期任务一致：不重叠、失败不中断、
 *     可停止）。
 *
 * 用例编号：TC-SCHED-1 ~ TC-SCHED-4。
 */

import {
  TaskPollerScheduler,
  type TaskSchedulerLogger,
} from "../../src/infrastructure/runtime/task-poller.scheduler";
import type { TaskPollerOutcome } from "../../src/application/runtime/task-poller";

/** 记录日志的假 logger。 */
class FakeLogger implements TaskSchedulerLogger {
  readonly infos: object[] = [];
  readonly warns: object[] = [];
  readonly errors: object[] = [];

  info(payload: object): void {
    this.infos.push(payload);
  }

  warn(payload: object): void {
    this.warns.push(payload);
  }

  error(payload: object): void {
    this.errors.push(payload);
  }
}

/** 可控的轮询替身。 */
class FakeRunner {
  readonly runs: number[] = [];
  /** 让这一轮挂住不结束（模拟长任务）。 */
  private hold = false;
  /** 挂住时的释放函数。 */
  private release: (() => void) | null = null;
  /** 抛错的轮次数。 */
  failures = 0;

  /** 下一轮挂住不结束。 */
  holdNext(): void {
    this.hold = true;
  }

  async pollOnce(): Promise<TaskPollerOutcome> {
    this.runs.push(Date.now());
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error("轮询炸了");
    }
    if (this.hold) {
      await new Promise<void>((resolve) => {
        this.release = resolve;
      });
    }
    return { tenants: 1, picked: 0, executed: 0, skipped: 0, failed: 0 };
  }

  /** 让当前这一轮结束。 */
  finish(): void {
    this.hold = false;
    this.release?.();
    this.release = null;
  }
}

describe("任务轮询调度器", () => {
  let logger: FakeLogger;
  let runner: FakeRunner;
  let scheduler: TaskPollerScheduler;

  beforeEach(() => {
    jest.useFakeTimers();
    logger = new FakeLogger();
    runner = new FakeRunner();
    scheduler = new TaskPollerScheduler(runner, 1000, logger);
  });

  afterEach(() => {
    scheduler.onModuleDestroy();
    jest.useRealTimers();
  });

  describe("TC-SCHED-1 定时轮询", () => {
    it("按周期触发轮询", async () => {
      scheduler.onModuleInit();

      await jest.advanceTimersByTimeAsync(3000);

      expect(runner.runs.length).toBe(3);
    });

    it("进程退出时清掉定时器", async () => {
      scheduler.onModuleInit();
      scheduler.onModuleDestroy();

      await jest.advanceTimersByTimeAsync(5000);

      expect(runner.runs.length).toBe(0);
    });
  });

  describe("TC-SCHED-2 不重叠", () => {
    it("上一轮没跑完就跳过这一轮", async () => {
      runner.holdNext();
      scheduler.onModuleInit();

      // 第 1 轮：开始并挂住。
      await jest.advanceTimersByTimeAsync(1000);
      expect(runner.runs.length).toBe(1);

      // 第 2 轮：上一轮还在跑 → 跳过。
      await jest.advanceTimersByTimeAsync(1000);
      expect(runner.runs.length).toBe(1);
      expect(logger.warns.length).toBe(1);

      // 第 1 轮结束后，第 3 轮照常。
      runner.finish();
      await jest.advanceTimersByTimeAsync(1000);
      expect(runner.runs.length).toBe(2);
    });
  });

  describe("TC-SCHED-3 失败不中断", () => {
    it("一轮抛错被记录，下一轮照常", async () => {
      runner.failures = 1;
      scheduler.onModuleInit();

      await jest.advanceTimersByTimeAsync(2000);

      expect(runner.runs.length).toBe(2);
      expect(logger.errors.length).toBe(1);
    });
  });

  describe("TC-SCHED-4 唤醒", () => {
    it("wake 立刻触发一轮（不等下一个周期）", async () => {
      scheduler.onModuleInit();

      scheduler.wake();
      await jest.advanceTimersByTimeAsync(0);

      expect(runner.runs.length).toBe(1);
    });
  });

  describe("TC-SCHED-5 可关闭", () => {
    it("enabled=false 时不启动定时器，wake 也不触发轮询", async () => {
      const off = new TaskPollerScheduler(runner, 1000, logger, { enabled: false });
      off.onModuleInit();

      off.wake();
      await jest.advanceTimersByTimeAsync(5000);

      expect(runner.runs.length).toBe(0);
      off.onModuleDestroy();
    });
  });
});

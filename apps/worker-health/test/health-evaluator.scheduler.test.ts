/**
 * 健康裁决调度器的行为测试（10 秒周期）。
 *
 * 覆盖的契约：
 *   - `docs/contracts/health-heartbeat.md` §3（Health Evaluator，10s 周期）；
 *   - `docs/conflict-ledger.md` 的 **C-08**（单一裁决器）；
 *   - `docs/engineering/deployment-topology.md` §1（worker-health 的运行形态）。
 *
 * 用例编号：TC-HEALTH-SCHED-1 ~ TC-HEALTH-SCHED-4。
 */

import type { HealthCyclePort, HealthCycleSummary } from "@agentvisor/health/application";

import {
  EVALUATOR_INTERVAL_MS,
  HealthEvaluatorScheduler,
  type SchedulerLogger,
} from "../src/health-evaluator.scheduler";

/** 不打日志的 logger 替身。 */
const silentLogger: SchedulerLogger = {
  info: (): void => undefined,
  warn: (): void => undefined,
  error: (): void => undefined,
};

const EMPTY_SUMMARY: HealthCycleSummary = {
  tenants: 0,
  evaluated: 0,
  changed: 0,
  deployments: 0,
  runtime_changed: 0,
  failures: [],
};

/** 一轮裁决的假实现。 */
class StubCycle implements HealthCyclePort {
  /** 被调用的次数。 */
  runCount = 0;
  /** 抛错的轮次（`null` = 不抛）。 */
  error: Error | null = null;
  /** 手动控制的"未决" promise（用于制造慢轮次）。 */
  pending: Promise<void> | null = null;

  async run(): Promise<HealthCycleSummary> {
    this.runCount += 1;
    if (this.pending !== null) {
      await this.pending;
    }
    if (this.error !== null) {
      throw this.error;
    }
    return EMPTY_SUMMARY;
  }
}

describe("健康裁决调度器", () => {
  let cycle: StubCycle;
  let scheduler: HealthEvaluatorScheduler;

  beforeEach(() => {
    jest.useFakeTimers();
    cycle = new StubCycle();
    scheduler = new HealthEvaluatorScheduler(cycle, silentLogger);
  });

  afterEach(() => {
    scheduler.onModuleDestroy();
    jest.useRealTimers();
  });

  describe("TC-HEALTH-SCHED-1 周期", () => {
    it("周期是 10 秒", () => {
      expect(EVALUATOR_INTERVAL_MS).toBe(10_000);
    });

    it("启动后每 10 秒跑一轮", async () => {
      scheduler.onModuleInit();

      await jest.advanceTimersByTimeAsync(EVALUATOR_INTERVAL_MS);
      expect(cycle.runCount).toBe(1);

      await jest.advanceTimersByTimeAsync(EVALUATOR_INTERVAL_MS);
      expect(cycle.runCount).toBe(2);
    });
  });

  describe("TC-HEALTH-SCHED-2 不重叠", () => {
    it("上一轮还没跑完 → 跳过这一轮", async () => {
      let release: (() => void) | undefined;
      cycle.pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      scheduler.onModuleInit();

      await jest.advanceTimersByTimeAsync(EVALUATOR_INTERVAL_MS);
      expect(cycle.runCount).toBe(1);

      // 上一轮仍在跑：再推进一个周期，这一轮必须被跳过。
      await jest.advanceTimersByTimeAsync(EVALUATOR_INTERVAL_MS);
      expect(cycle.runCount).toBe(1);

      release?.();
      await jest.advanceTimersByTimeAsync(0);
    });
  });

  describe("TC-HEALTH-SCHED-3 失败不影响后续", () => {
    it("一轮抛错 → 被捕获，下一轮照常执行", async () => {
      cycle.error = new Error("数据库不可用");
      scheduler.onModuleInit();

      await jest.advanceTimersByTimeAsync(EVALUATOR_INTERVAL_MS);
      expect(cycle.runCount).toBe(1);

      cycle.error = null;
      await jest.advanceTimersByTimeAsync(EVALUATOR_INTERVAL_MS);
      expect(cycle.runCount).toBe(2);
    });
  });

  describe("TC-HEALTH-SCHED-4 停止", () => {
    it("销毁后不再触发", async () => {
      scheduler.onModuleInit();
      await jest.advanceTimersByTimeAsync(EVALUATOR_INTERVAL_MS);
      expect(cycle.runCount).toBe(1);

      scheduler.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(EVALUATOR_INTERVAL_MS * 3);
      expect(cycle.runCount).toBe(1);
    });
  });
});

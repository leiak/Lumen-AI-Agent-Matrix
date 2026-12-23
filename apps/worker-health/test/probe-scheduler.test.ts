/**
 * 探测调度器的行为测试（周期任务）。
 *
 * 覆盖的契约：
 *   - `docs/contracts/health-heartbeat.md` §2.4（`probe` 是平台内部周期任务，
 *     **无对外公开接口**）、§6（探测周期 `min(heartbeat_interval_sec, 60)` 秒）；
 *   - `docs/conflict-ledger.md` 的 **C-08**（单一裁决器；探测只写证据）；
 *   - `docs/engineering/deployment-topology.md` §1（worker-health 的运行形态）。
 *
 * 用例编号：TC-HEALTH-SCHED-5 ~ TC-HEALTH-SCHED-8。
 */

import type { ProbeCyclePort, ProbeCycleSummary } from "@agentvisor/health/application";

import { PROBE_CYCLE_INTERVAL_MS, ProbeScheduler } from "../src/probe-scheduler";
import type { SchedulerLogger } from "../src/periodic-scheduler";

/** 记录日志调用的 logger 替身。 */
function recordingLogger(): SchedulerLogger & { errors: string[]; infos: string[] } {
  const errors: string[] = [];
  const infos: string[] = [];
  return {
    errors,
    infos,
    info: (payload: object): void => {
      infos.push(JSON.stringify(payload));
    },
    warn: (): void => undefined,
    error: (payload: object): void => {
      errors.push(JSON.stringify(payload));
    },
  };
}

const EMPTY_SUMMARY: ProbeCycleSummary = {
  tenants: 0,
  due: 0,
  probed: 0,
  healthy: 0,
  failed: 0,
  failures: [],
};

/** 一轮探测的假实现。 */
class StubProbeCycle implements ProbeCyclePort {
  runCount = 0;
  error: Error | null = null;
  pending: Promise<void> | null = null;
  /** 返回的汇总。 */
  summary: ProbeCycleSummary = EMPTY_SUMMARY;

  async run(): Promise<ProbeCycleSummary> {
    this.runCount += 1;
    if (this.pending !== null) {
      await this.pending;
    }
    if (this.error !== null) {
      throw this.error;
    }
    return this.summary;
  }
}

describe("探测调度器", () => {
  let cycle: StubProbeCycle;
  let scheduler: ProbeScheduler;

  beforeEach(() => {
    jest.useFakeTimers();
    cycle = new StubProbeCycle();
    scheduler = new ProbeScheduler(cycle, recordingLogger());
  });

  afterEach(() => {
    scheduler.onModuleDestroy();
    jest.useRealTimers();
  });

  describe("TC-HEALTH-SCHED-5 周期", () => {
    it("调度周期是 10 秒（不小于最小探测周期 10 秒）", () => {
      expect(PROBE_CYCLE_INTERVAL_MS).toBe(10_000);
    });

    it("启动后每 10 秒跑一轮", async () => {
      scheduler.onModuleInit();

      await jest.advanceTimersByTimeAsync(PROBE_CYCLE_INTERVAL_MS);
      expect(cycle.runCount).toBe(1);

      await jest.advanceTimersByTimeAsync(PROBE_CYCLE_INTERVAL_MS);
      expect(cycle.runCount).toBe(2);
    });
  });

  describe("TC-HEALTH-SCHED-6 不重叠", () => {
    it("上一轮还没跑完 → 跳过这一轮", async () => {
      let release: (() => void) | undefined;
      cycle.pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      scheduler.onModuleInit();

      await jest.advanceTimersByTimeAsync(PROBE_CYCLE_INTERVAL_MS);
      expect(cycle.runCount).toBe(1);

      await jest.advanceTimersByTimeAsync(PROBE_CYCLE_INTERVAL_MS);
      expect(cycle.runCount).toBe(1);

      release?.();
      await jest.advanceTimersByTimeAsync(0);
    });
  });

  describe("TC-HEALTH-SCHED-7 失败不影响后续", () => {
    it("一轮抛错 → 被捕获，下一轮照常执行", async () => {
      cycle.error = new Error("数据库不可用");
      scheduler.onModuleInit();

      await jest.advanceTimersByTimeAsync(PROBE_CYCLE_INTERVAL_MS);
      expect(cycle.runCount).toBe(1);

      cycle.error = null;
      await jest.advanceTimersByTimeAsync(PROBE_CYCLE_INTERVAL_MS);
      expect(cycle.runCount).toBe(2);
    });
  });

  describe("TC-HEALTH-SCHED-8 停止", () => {
    it("销毁后不再触发", async () => {
      scheduler.onModuleInit();
      await jest.advanceTimersByTimeAsync(PROBE_CYCLE_INTERVAL_MS);
      expect(cycle.runCount).toBe(1);

      scheduler.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(PROBE_CYCLE_INTERVAL_MS * 3);
      expect(cycle.runCount).toBe(1);
    });
  });
});

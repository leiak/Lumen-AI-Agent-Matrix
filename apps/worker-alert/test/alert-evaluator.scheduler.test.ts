/**
 * 告警评估**调度器**的测试。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` §12（R-43 独立进程、单写者语义、R-45 单租户失败隔离）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 6 第 17 ~ 20 条（60 秒周期、单写者、失败不中断）。
 *
 * ## 三条纪律落在这一层
 *
 * | 纪律         | 落点                                             |
 * | ------------ | ------------------------------------------------ |
 * | **不重叠**   | 上一轮没跑完就跳过本轮（评估会打指标后端）        |
 * | **失败不中断** | 一轮抛错被捕获并记日志，下一轮照常              |
 * | **可停止**   | `onModuleDestroy` 清掉定时器，不留悬挂句柄         |
 *
 * "失败不中断"这一条尤其重要：引擎挂掉意味着去抖计数**永久停更**，
 * 而去抖计数停更意味着**告警永远不再触发**——一个静默失效的告警系统
 * 比一个报错的告警系统危险得多。
 *
 * 用例编号：TC-ALERT-SCHED-1 ~ TC-ALERT-SCHED-10。
 */

import type { AlertCycleSummary, RunAlertCycleUseCase } from "@agentvisor/alert/application";

import { AlertEvaluatorScheduler } from "../src/alert-evaluator.scheduler";
import type { SchedulerLogger } from "../src/periodic-scheduler";

/** 记录日志调用的假日志器。 */
class FakeLogger implements SchedulerLogger {
  readonly infos: { payload: object; message?: string }[] = [];
  readonly warns: { payload: object; message?: string }[] = [];
  readonly errors: { payload: object; message?: string }[] = [];

  info(payload: object, message?: string): void {
    this.infos.push({ payload, message });
  }

  warn(payload: object, message?: string): void {
    this.warns.push({ payload, message });
  }

  error(payload: object, message?: string): void {
    this.errors.push({ payload, message });
  }
}

/** 空汇总。 */
const EMPTY: AlertCycleSummary = {
  tenants: 0,
  rules: 0,
  changed: 0,
  skipped: 0,
  notified: 0,
  failures: [],
};

describe("一轮评估", () => {
  it("TC-ALERT-SCHED-1：跑一轮 → 调用编排器并记**完成**日志", async () => {
    const logger = new FakeLogger();
    const cycle = { run: jest.fn(async () => EMPTY) };
    const scheduler = new AlertEvaluatorScheduler(
      cycle as unknown as RunAlertCycleUseCase,
      logger,
      60000,
    );
    await scheduler.runOnce();
    expect(cycle.run).toHaveBeenCalledTimes(1);
    expect(logger.infos).toHaveLength(1);
    expect(logger.infos[0]?.message).toBe("告警评估轮次完成");
  });

  it("TC-ALERT-SCHED-2：汇总数字进日志", async () => {
    const logger = new FakeLogger();
    const cycle = {
      run: jest.fn(async () => ({ ...EMPTY, tenants: 3, rules: 7, changed: 2, notified: 2 })),
    };
    const scheduler = new AlertEvaluatorScheduler(
      cycle as unknown as RunAlertCycleUseCase,
      logger,
      60000,
    );
    await scheduler.runOnce();
    const payload = logger.infos[0]?.payload as Record<string, unknown>;
    expect(payload["tenants"]).toBe(3);
    expect(payload["rules"]).toBe(7);
    expect(payload["changed"]).toBe(2);
    expect(payload["notified"]).toBe(2);
  });

  it("TC-ALERT-SCHED-3：有失败 → **warn** 并**逐条**列出失败明细", async () => {
    const logger = new FakeLogger();
    const cycle = {
      run: jest.fn(async () => ({
        ...EMPTY,
        failures: [{ scope: "tn_a/alr_x", message: "指标查询失败" }],
      })),
    };
    const scheduler = new AlertEvaluatorScheduler(
      cycle as unknown as RunAlertCycleUseCase,
      logger,
      60000,
    );
    await scheduler.runOnce();
    expect(logger.infos).toHaveLength(0);
    expect(logger.warns).toHaveLength(1);
    const payload = logger.warns[0]?.payload as Record<string, unknown>;
    expect(payload["failures"]).toBe(1);
    expect(payload["details"]).toEqual([{ scope: "tn_a/alr_x", message: "指标查询失败" }]);
  });
});

describe("失败**不中断**", () => {
  it("TC-ALERT-SCHED-4：整轮抛错 → 记 error 日志，**不**向外抛", async () => {
    const logger = new FakeLogger();
    const cycle = {
      run: jest.fn(async () => {
        throw new Error("数据库不可用");
      }),
    };
    const scheduler = new AlertEvaluatorScheduler(
      cycle as unknown as RunAlertCycleUseCase,
      logger,
      60000,
    );
    await expect(scheduler.runOnce()).resolves.toBeUndefined();
    expect(logger.errors).toHaveLength(1);
    expect(logger.errors[0]?.message).toBe("告警评估轮次失败");
    expect(logger.errors[0]?.payload).toMatchObject({ reason: "数据库不可用" });
  });

  it("TC-ALERT-SCHED-5：失败之后下一轮**照常**跑", async () => {
    const logger = new FakeLogger();
    const cycle = {
      run: jest
        .fn<Promise<AlertCycleSummary>, []>()
        .mockRejectedValueOnce(new Error("抖动"))
        .mockResolvedValue(EMPTY),
    };
    const scheduler = new AlertEvaluatorScheduler(
      cycle as unknown as RunAlertCycleUseCase,
      logger,
      60000,
    );
    await scheduler.runOnce();
    await scheduler.runOnce();
    expect(cycle.run).toHaveBeenCalledTimes(2);
    expect(logger.errors).toHaveLength(1);
    expect(logger.infos).toHaveLength(1);
  });
});

describe("**单写者**：不重叠", () => {
  it("TC-ALERT-SCHED-6：上一轮没跑完 → 本轮**跳过**（不排队、不并发）", async () => {
    const logger = new FakeLogger();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cycle = {
      run: jest.fn(async () => {
        await gate;
        return EMPTY;
      }),
    };
    const scheduler = new AlertEvaluatorScheduler(
      cycle as unknown as RunAlertCycleUseCase,
      logger,
      60000,
    );

    const first = scheduler.runOnce();
    // 第一轮还在跑（卡在 gate 上），第二轮必须被跳过。
    await scheduler.runOnce();
    expect(cycle.run).toHaveBeenCalledTimes(1);
    expect(logger.warns.some((item) => item.message?.includes("跳过"))).toBe(true);

    release?.();
    await first;
  });

  it("TC-ALERT-SCHED-7：上一轮结束后，下一轮**可以**再跑", async () => {
    const logger = new FakeLogger();
    const cycle = { run: jest.fn(async () => EMPTY) };
    const scheduler = new AlertEvaluatorScheduler(
      cycle as unknown as RunAlertCycleUseCase,
      logger,
      60000,
    );
    await scheduler.runOnce();
    await scheduler.runOnce();
    expect(cycle.run).toHaveBeenCalledTimes(2);
    expect(logger.warns).toHaveLength(0);
  });
});

describe("生命周期", () => {
  it("TC-ALERT-SCHED-8：`onModuleInit` 之后会**按周期**触发", async () => {
    jest.useFakeTimers();
    try {
      const logger = new FakeLogger();
      const cycle = { run: jest.fn(async () => EMPTY) };
      const scheduler = new AlertEvaluatorScheduler(
        cycle as unknown as RunAlertCycleUseCase,
        logger,
        60000,
      );
      scheduler.onModuleInit();
      await jest.advanceTimersByTimeAsync(60000);
      expect(cycle.run).toHaveBeenCalledTimes(1);
      scheduler.onModuleDestroy();
    } finally {
      jest.useRealTimers();
    }
  });

  it("TC-ALERT-SCHED-9：`onModuleDestroy` 之后**不再**触发", async () => {
    jest.useFakeTimers();
    try {
      const logger = new FakeLogger();
      const cycle = { run: jest.fn(async () => EMPTY) };
      const scheduler = new AlertEvaluatorScheduler(
        cycle as unknown as RunAlertCycleUseCase,
        logger,
        60000,
      );
      scheduler.onModuleInit();
      scheduler.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(180000);
      expect(cycle.run).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("TC-ALERT-SCHED-10：定时器触发时的异常**不会**逃逸成未处理的拒绝", async () => {
    jest.useFakeTimers();
    try {
      const logger = new FakeLogger();
      const cycle = {
        run: jest.fn(async () => {
          throw new Error("抖动");
        }),
      };
      const scheduler = new AlertEvaluatorScheduler(
        cycle as unknown as RunAlertCycleUseCase,
        logger,
        60000,
      );
      scheduler.onModuleInit();
      await jest.advanceTimersByTimeAsync(60000);
      expect(logger.errors).toHaveLength(1);
      scheduler.onModuleDestroy();
    } finally {
      jest.useRealTimers();
    }
  });
});

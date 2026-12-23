/**
 * 异步任务轮询的**调度器**（宿主层的定时器）。
 *
 * 契约依据：
 *   - `docs/engineering/deployment-topology.md` §1（本地由 api 进程内的轮询器
 *     执行异步任务；生产由 `worker-task` 独立承担，api 侧用
 *     `PLATFORM_TASK_POLLER_ENABLED=false` 关掉）；
 *   - `docs/contracts/stream-async.md` §7（24 小时上限）。
 *
 * ## 为什么调度器在**基础设施层**
 *
 * 定时器是**宿主环境**的产物：它绑在进程生命周期上，进程退出时要被清掉。
 * 应用层（ES-10 / ES-11）只描述"跑一轮要做什么"，不描述"什么时候跑"。
 * 于是这里只做三件事：持有定时器、防重叠、失败不中断——
 * 全部是**进程级**的机械纪律，不含任何业务判定。
 *
 * ## 三条节奏纪律
 *
 * 与 `apps/worker-health` 的周期任务一致：
 *
 *   ① **不重叠**：上一轮没跑完就跳过这一轮——库里压力大时并发跑轮只会更糟；
 *   ② **失败不中断**：一轮抛错被记日志，下一轮照常（否则一次抖动就让任务
 *      永远停更，而 24 小时上限是兜底不是常态）；
 *   ③ **可停止**：进程退出时清掉定时器，不留悬挂句柄。
 */

import type { TaskPollerOutcome } from "../../application/runtime/task-poller";
import type { TaskWakeup } from "../../application/runtime/task-dispatcher";

/** 调度器用到的最小日志接口（结构化日志由 `@agentvisor/logger` 提供）。 */
export interface TaskSchedulerLogger {
  info(payload: object, message?: string): void;
  warn(payload: object, message?: string): void;
  error(payload: object, message?: string): void;
}

/** 轮询器的最小结构（应用层 `TaskPoller` 天然满足）。 */
export interface TaskPollRunner {
  pollOnce(): Promise<TaskPollerOutcome>;
}

/** 调度器的可调参数。 */
export interface TaskPollerSchedulerOptions {
  /**
   * 是否启用轮询。
   *
   * 本地为 `true`（任务服务与 api 同进程）；生产由 `worker-task` 独立承担时
   * api 侧置 `false`（部署拓扑 §1）——此时调度器**完全不启动定时器**，
   * 唤醒也变成空操作。
   */
  readonly enabled?: boolean;
}

/** 异步任务轮询的调度器。 */
export class TaskPollerScheduler implements TaskWakeup {
  private timer: ReturnType<typeof setInterval> | undefined;
  /** 上一轮是否仍在跑（用于防重叠）。 */
  private running = false;
  /**
   * 轮询是否启用（**只读**）。
   *
   * 公开它是为了让运维能直接问"这台机器现在到底在不在轮询"——
   * 生产里 api 与 `worker-task` 二选一（部署拓扑 §1），这个开关的值决定
   * 异步任务由谁执行，而它是**进程级**的事实，不该只能从日志里猜。
   */
  readonly enabled: boolean;

  constructor(
    private readonly runner: TaskPollRunner,
    private readonly intervalMs: number,
    private readonly logger: TaskSchedulerLogger,
    options: TaskPollerSchedulerOptions = {},
  ) {
    this.enabled = options.enabled ?? true;
  }

  /** 进程启动后开始按周期跑。 */
  onModuleInit(): void {
    if (!this.enabled) {
      // 生产由 `worker-task` 承担时，api 侧不轮询（部署拓扑 §1）。
      this.logger.info({ enabled: false }, "异步任务轮询未启用（由 worker-task 承担）");
      return;
    }
    this.timer = setInterval(() => {
      void this.runOnce();
    }, this.intervalMs);
  }

  /** 进程退出前停掉定时器。 */
  onModuleDestroy(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /**
   * 唤醒轮询（受理异步任务后立即触发一轮）。
   *
   * 失败只告警不阻断——任务停在 `pending`，下一轮会捡起来。
   */
  wake(): void {
    if (!this.enabled) {
      return;
    }
    void this.runOnce();
  }

  /**
   * 跑一轮。
   *
   * 上一轮仍在跑时**直接跳过**（不排队、不并发）。
   */
  async runOnce(): Promise<void> {
    if (this.running) {
      this.logger.warn({ skipped: true }, "上一轮任务轮询尚未结束，跳过本轮");
      return;
    }

    this.running = true;
    try {
      await this.runner.pollOnce();
    } catch (error) {
      // 失败不中断：下一轮照常。
      this.logger.error(
        { reason: error instanceof Error ? error.message : String(error) },
        "异步任务轮询失败",
      );
    } finally {
      this.running = false;
    }
  }
}

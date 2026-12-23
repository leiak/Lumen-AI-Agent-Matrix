/**
 * 周期任务的**公共骨架**。
 *
 * `worker-health` 进程里有两类周期任务：
 *
 *   ① **裁决**（10 秒一轮）——把三条证据收敛成观测态（C-08 的单一裁决器）；
 *   ② **探测**（10 秒一轮）——平台主动打智能体的健康端点，产出 `source='probe'` 证据。
 *
 * 它们的节奏纪律完全一样，所以骨架只写一次：
 *
 * - **不重叠**：上一轮还没跑完就跳过这一轮——
 *   库压力大时并发跑轮只会让情况更糟；
 * - **失败不中断**：一轮抛错被捕获并记日志，下一轮照常
 *   （否则一次抖动就让观测态永久停更）；
 * - **可停止**：`onModuleDestroy` 清掉定时器，进程退出时不留悬挂句柄。
 *
 * 本文件**不含**任何业务判定——判定在 `@agentvisor/health` 包里
 * （`apps/` 之间禁止互相依赖，ES-04；两份裁决器等于没有裁决器）。
 */

/** 调度器用到的最小日志接口（结构化日志由 `@agentvisor/logger` 提供）。 */
export interface SchedulerLogger {
  info(payload: object, message?: string): void;
  warn(payload: object, message?: string): void;
  error(payload: object, message?: string): void;
}

/** 周期任务骨架。 */
export abstract class PeriodicScheduler {
  private timer: ReturnType<typeof setInterval> | undefined;
  /** 上一轮是否仍在跑（用于防重叠）。 */
  private running = false;

  constructor(
    private readonly intervalMs: number,
    protected readonly logger: SchedulerLogger,
  ) {}

  /** 进程启动后开始按周期跑。 */
  onModuleInit(): void {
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
   * 跑一轮。
   *
   * 上一轮仍在跑时**直接跳过**（不排队、不并发）。
   */
  async runOnce(): Promise<void> {
    if (this.running) {
      this.logger.warn({ skipped: true }, "上一轮任务尚未结束，跳过本轮");
      return;
    }

    this.running = true;
    try {
      await this.execute();
    } catch (error) {
      // 失败不中断：下一轮照常（否则一次抖动就让观测态永久停更）。
      this.logger.error(
        { reason: error instanceof Error ? error.message : String(error) },
        this.failureMessage(),
      );
    } finally {
      this.running = false;
    }
  }

  /** 真正的一轮——由子类实现（各自的业务语义）。 */
  protected abstract execute(): Promise<void>;

  /** 整轮失败时用的日志文案。 */
  protected abstract failureMessage(): string;
}

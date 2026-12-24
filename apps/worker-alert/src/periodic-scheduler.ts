/**
 * 周期任务的**公共骨架**。
 *
 * `worker-alert` 进程里只有一类周期任务——**告警评估**（60 秒一轮）。
 * 它的节奏纪律有三条：
 *
 * - **不重叠**：上一轮还没跑完就跳过这一轮——
 *   评估会打指标后端，重叠只会让后端压力翻倍；
 * - **失败不中断**：一轮抛错被捕获并记日志，下一轮照常
 *   （否则一次抖动就让去抖计数永久停更）；
 * - **可停止**：`onModuleDestroy` 清掉定时器，进程退出时不留悬挂句柄。
 *
 * ## 为什么这份骨架是**复制**的而不是**共享**的
 *
 * `apps/worker-health` 里有一份几乎一样的骨架。共享它需要抽成包
 * （`packages/*` 才是跨 app 的共享单元，ES-04：`apps/` 之间**不得**互相依赖）。
 *
 * 现在的取舍是**各写一份**：这份骨架只有 40 行、纪律只有三条，
 * 抽包的收益（省 40 行）抵不上它引入的依赖边与"通用调度器包"这种
 * 容易长成垃圾桶的抽象。等第三个 worker 需要它时再抽——
 * 那时抽象的形状才是对的。
 *
 * 本文件**不含**任何业务判定——判定在 `@agentvisor/alert` 包里。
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
      // 失败不中断：下一轮照常（否则一次抖动就让去抖计数永久停更）。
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

/**
 * 编排 worker 的**生命周期托管**（NestJS provider）。
 *
 * ## 它解决什么
 *
 * `Worker.run()` 是一个**永不 resolve** 的 promise——它一直轮询任务队列，
 * 直到进程被关停。而 Nest 的生命周期钩子里：
 *
 *   - `onModuleInit` **可以** await，但 await 一个永不 resolve 的 promise
 *     就等于**把启动卡死**；
 *   - `onModuleDestroy` **必须** await（否则关停时连接还挂着）。
 *
 * 所以分工是：`onModuleInit` 只负责**建好** worker 并把 `run()` 的 promise
 * **存起来**（不 await），`onModuleDestroy` 再 await 它收尾。
 *
 * ## 为什么启动失败就**炸**
 *
 * 连不上 Temporal 的 worker 是一个**没有用**的 worker——它启动成功、
 * 进程健康、端口正常，但一个任务也取不到。
 * 那是最难排查的一类故障（监控全绿，业务全停）。
 * 所以这里 fail fast（CF-02）：建连失败就让进程起不来。
 */

import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";

import { loadConfig } from "@agentvisor/config";
import { createLogger } from "@agentvisor/logger";

import { ORCHESTRATION_ACTIVITIES } from "../activities/orchestration-activities";
import type { OrchestrationActivities } from "../activities/orchestration-activity-types";
import { OrchestrationTemporalWorker } from "./orchestration-worker";

/** 编排 worker 的生命周期托管。 */
@Injectable()
export class OrchestrationWorkerRunner implements OnModuleInit, OnModuleDestroy {
  private worker: OrchestrationTemporalWorker | undefined;

  /** `run()` 的 promise——**永不 resolve**，直到关停。 */
  private running: Promise<void> | undefined;

  private readonly logger = createLogger({ service: "agentvisor-orchestrator-service" });

  constructor(
    @Inject(ORCHESTRATION_ACTIVITIES)
    private readonly activities: OrchestrationActivities,
  ) {}

  /** 建连 + 建 worker + 开始轮询（**不** await `run()`）。 */
  async onModuleInit(): Promise<void> {
    const config = loadConfig();
    if (!config.ok) {
      throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
    }
    const env = config.env;
    this.worker = await OrchestrationTemporalWorker.create({
      address: env.TEMPORAL_ADDRESS,
      namespace: env.TEMPORAL_NAMESPACE,
      taskQueue: env.TEMPORAL_TASK_QUEUE,
      tls: env.TEMPORAL_TLS,
      apiKey: env.TEMPORAL_API_KEY,
      activities: this.activities,
    });
    this.running = this.worker.run();
    // `run()` 在关停时会 reject——那不是"未处理的异常"，
    // 但没人接住的话 Node 会把它当成**未处理的拒绝**并终止进程。
    this.running.catch((error: unknown) => {
      this.logger.error({ error: String(error) }, "编排 worker 轮询异常退出");
    });
    this.logger.info(
      { taskQueue: env.TEMPORAL_TASK_QUEUE, namespace: env.TEMPORAL_NAMESPACE },
      "编排 worker 已开始轮询",
    );
  }

  /** 关停 worker（先停轮询，再关连接）。 */
  async onModuleDestroy(): Promise<void> {
    const worker = this.worker;
    this.worker = undefined;
    if (worker !== undefined) {
      await worker.shutdown();
    }
    await this.running?.catch(() => undefined);
    this.running = undefined;
  }
}

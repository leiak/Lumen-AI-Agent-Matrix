import { Module } from "@nestjs/common";
import { createLogger } from "@agentvisor/logger";

import { IdleWorker } from "./idle-worker";

/**
 * `worker-outbox` 的根模块。
 *
 * 分层约束（工程规范 §2）：接口层只做路由与鉴权，用例在应用层，
 * 领域规则在 domain 层（纯 TS），外部客户端在 infrastructure 层。
 *
 * ## 当前它装了什么
 *
 * 只有**空转保活**（`IdleWorker`）：事件投递循环属于 M4 切片，
 * 还没实现。保活的作用是让"进程活着但业务循环没写"这件事**显形**，
 * 而不是让容器以 `exited (0)` 的姿态静默消失。
 */
@Module({
  imports: [],
  controllers: [],
  providers: [
    {
      provide: IdleWorker,
      useFactory: (): IdleWorker =>
        new IdleWorker({
          pendingWork: "事件投递循环（event_outbox → 事件总线，at-least-once + 消费端幂等）",
          milestone: "M4",
          heartbeatMs: 60_000,
          logger: createLogger({ service: "agentvisor-worker-outbox" }),
        }),
    },
  ],
})
export class AppModule {}

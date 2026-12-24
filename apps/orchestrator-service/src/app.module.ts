import { Module } from "@nestjs/common";

import { InfrastructureModule } from "./infrastructure/infrastructure.module";
import { OrchestrationWorkerRunner } from "./temporal/orchestration-worker.runner";

/**
 * `orchestrator-service` 的根模块。
 *
 * 分层约束（工程规范 §2）：接口层只做路由与鉴权，用例在应用层，
 * 领域规则在 domain 层（纯 TS），外部客户端在 infrastructure 层。
 *
 * ## 当前它装了什么
 *
 * ① **基础设施**（`InfrastructureModule`）：连接池、三个 PostgreSQL 仓储、
 *    出向凭证解析、HTTP 客户端、以及由它们装配出的 **Activity 实现**；
 * ② **worker 托管**（`OrchestrationWorkerRunner`）：建连、注册工作流与
 *    Activity、开始轮询任务队列。
 *
 * ## 它**不**监听 HTTP
 *
 * 这个进程没有对外接口——它是**执行侧**。编排的提交入口在 `apps/api`
 * （ES-01：api 是唯一业务入口），这里只负责把 Temporal 队列里的活干完。
 */
@Module({
  imports: [InfrastructureModule],
  controllers: [],
  providers: [OrchestrationWorkerRunner],
})
export class AppModule {}

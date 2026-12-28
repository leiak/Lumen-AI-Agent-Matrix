/**
 * 实时事件模块（接口层）：智能体上报事件 + 项目事件流。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `reportAgentEvent` / `streamEvents`；
 *   - `docs/contracts/api-index.md` §2.1（B 类 / A 类路径）与 §8（`event:stream`）；
 *   - `docs/adr/0010-event-bus-and-outbox.md` 决策 1 / 5 / 7；
 *   - `docs/platform/audit-events.md` 规则 A-01 / A-03 / A-16 / A-26 ~ A-28。
 *
 * ## 依赖方向
 *
 * ```text
 * interface/events ──依赖──▶ application/events（端口 + 用例）
 *        │                            │
 *        └──────────────┬─────────────┘
 *                       ▼
 *              infrastructure/events（实现）
 * ```
 *
 * ## 三条装配纪律（与 `RuntimeModule` 一致）
 *
 *   ① **配置在装配期读取**（CF-02：fail fast）——轮询间隔、批量大小、心跳间隔、
 *      单条连接最长存活全部来自配置，配置缺失就在启动时炸；
 *   ② **共享装配单例**——`RedisInvocationCounter` 来自 `InfrastructureModule`：
 *      事件流的并发额度（D3）必须与调用流的并发额度**共用同一个计数器**，
 *      否则两个端点各算各的，总并发会翻倍；
 *      `AuthGuard` / `PermissionGuard` / `AuthorizationService` 来自 `AgentsModule`：
 *      认证与授权原语**全进程只有一套**——否则同一个请求在不同端点上会被解析成
 *      不同主体，鉴权结果也就不可比了；
 *   ③ **依赖方向单一**——接口层不 import 任何 `pg` / `redis`。
 */

import { Module } from "@nestjs/common";
import { RedisInvocationCounter } from "@agentvisor/agent-runtime";
import { loadConfig, type BaseEnv } from "@agentvisor/config";

import { ReportAgentEventUseCase } from "../../application/events/report-agent-event.usecase";
import {
  ProjectEventStreamUseCase,
  type ProjectEventStreamOptions,
} from "../../application/events/project-event-stream.usecase";
import { InfrastructureModule } from "../../infrastructure/infrastructure.module";
import { PostgresEventRepository } from "../../infrastructure/events/postgres-event.repository";
import { AgentsModule } from "../agents/agents.module";
import { AgentEventController } from "./agent-event.controller";
import { ProjectEventStreamController } from "./project-event-stream.controller";

/**
 * 读取并校验配置。
 *
 * **fail fast（CF-02）**：配置缺失 / 非法就在模块初始化时炸。
 */
function loadEnvOrThrow(): BaseEnv {
  const config = loadConfig();
  if (!config.ok) {
    throw new Error(`配置校验失败：\n${config.issues.join("\n")}`);
  }
  return config.env;
}

/**
 * 事件流的运行参数。
 *
 * `projectQps` / `maxStreamConnections` / `rateWindowSeconds` 来自**限流配置**
 * （D1 / D3 / 速率窗口），其余是事件流**自己的**节奏参数——
 * 它们决定"事件多久到一次"与"一条流最多活多久"，与限流是两回事。
 */
function streamOptions(env: BaseEnv): ProjectEventStreamOptions {
  return {
    projectQps: env.RATE_LIMIT_PROJECT_QPS,
    maxStreamConnections: env.RATE_LIMIT_STREAM_CONNECTIONS_PER_PROJECT,
    rateWindowSeconds: env.RATE_LIMIT_WINDOW_SEC,
    pollIntervalMs: env.EVENT_STREAM_POLL_INTERVAL_MS,
    batchSize: env.EVENT_STREAM_BATCH_SIZE,
    keepAliveMs: env.EVENT_STREAM_KEEPALIVE_MS,
    maxDurationMs: env.EVENT_STREAM_MAX_DURATION_MS,
  };
}

@Module({
  imports: [InfrastructureModule, AgentsModule],
  controllers: [AgentEventController, ProjectEventStreamController],
  providers: [
    // ---- 用例 ----
    {
      provide: ReportAgentEventUseCase,
      useFactory: (repository: PostgresEventRepository): ReportAgentEventUseCase =>
        new ReportAgentEventUseCase(repository),
      inject: [PostgresEventRepository],
    },
    {
      provide: ProjectEventStreamUseCase,
      useFactory: (
        repository: PostgresEventRepository,
        counters: RedisInvocationCounter,
      ): ProjectEventStreamUseCase =>
        new ProjectEventStreamUseCase(repository, counters, streamOptions(loadEnvOrThrow())),
      inject: [PostgresEventRepository, RedisInvocationCounter],
    },
  ],
})
export class EventsModule {}

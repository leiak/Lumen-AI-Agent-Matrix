/**
 * 任务轮询调度器的**日志适配器**。
 *
 * 契约依据：工程规范 ES-61（密钥明文不得进日志）、§11（可观测性）。
 *
 * ## 为什么不用 Nest 的 `Logger` 直接注入
 *
 * 调度器（`TaskPollerScheduler`）定义的是一个**窄接口**
 * （`info` / `warn` / `error`），它属于基础设施层，不该依赖 NestJS 的
 * `Logger`（那是框架类型，出现在非 Nest 的层里会让这一层无法被独立测试）。
 *
 * 适配器把 `@agentvisor/logger` 的结构化 logger 接到这个窄接口上，顺带拿到
 * **脱敏**：pino 的 `redact` hook 会把敏感键（`secret` / `token` / `password` …）
 * 换成 `[REDACTED]`——轮询日志里万一带上了不该带的东西，也会被自动抹掉。
 */

import { createLogger } from "@agentvisor/logger";

import type { TaskSchedulerLogger } from "@agentvisor/task-runtime/infrastructure";

/** 平台任务轮询日志适配器。 */
export class PlatformTaskSchedulerLogger implements TaskSchedulerLogger {
  private readonly logger = createLogger({ service: "agentvisor-api" });

  info(payload: object, message?: string): void {
    this.logger.info(payload, message);
  }

  warn(payload: object, message?: string): void {
    this.logger.warn(payload, message);
  }

  error(payload: object, message?: string): void {
    this.logger.error(payload, message);
  }
}

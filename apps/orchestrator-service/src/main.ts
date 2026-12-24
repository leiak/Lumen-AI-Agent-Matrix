import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { loadConfig } from "@agentvisor/config";
import { createLogger } from "@agentvisor/logger";

/**
 * `orchestrator-service` 进程入口。
 *
 * 后台 worker **不监听 HTTP**（用 `createApplicationContext`），
 * 生命周期由编排平台 / CronJob 管理。
 *
 * worker 本身由 `OrchestrationWorkerRunner` 这个 provider 托管：
 * 启动时建连并开始轮询，关停时（`enableShutdownHooks` 收到 SIGTERM/SIGINT）
 * 停止轮询并关闭连接。
 */
async function bootstrap(): Promise<void> {
  const logger = createLogger({ service: "agentvisor-orchestrator-service" });
  const config = loadConfig();
  if (!config.ok) {
    logger.error({ issues: config.issues }, "配置校验失败");
    throw new Error("配置校验失败，拒绝启动");
  }

  const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  app.enableShutdownHooks();
  logger.info("agentvisor-orchestrator-service 已启动");
}

void bootstrap();

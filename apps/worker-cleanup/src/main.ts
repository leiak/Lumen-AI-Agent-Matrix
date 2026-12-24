import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { RetentionCleanupRunner, retentionExitCode } from "./retention-cleanup.runner";
import { loadConfig } from "@agentvisor/config";
import { createLogger } from "@agentvisor/logger";

/**
 * `worker-cleanup` 进程入口。
 *
 * 后台 worker **不监听 HTTP**（用 `createApplicationContext`），
 * 生命周期由编排平台 / CronJob 管理。
 *
 * ## 一次运行 = 一轮清理
 *
 * 生产上它是 **CronJob**（`docs/engineering/deployment-topology.md`）：
 * 每天定点跑一轮，跑完就退出。因此这个进程**不是常驻的**——
 * 起进程 → 跑一轮 → 关连接池 → 退出。
 *
 * ## 退出码
 *
 * | 退出码 | 含义                                                   |
 * | ------ | ------------------------------------------------------ |
 * | 0      | 一轮清理全部成功                                       |
 * | 1      | 有清理项失败（逐项失败已写日志）                       |
 * | 非 0/1 | 进程级失败（配置不合法、保留期策略读不出来等），抛异常 |
 *
 * 有失败项时退出码为 1，是为了让 CronJob 把这次运行标成失败——
 * "部分没清掉"不能伪装成"跑过了"。
 */
async function bootstrap(): Promise<void> {
  const logger = createLogger({ service: "agentvisor-worker-cleanup" });
  const config = loadConfig();
  if (!config.ok) {
    logger.error({ issues: config.issues }, "配置校验失败");
    throw new Error("配置校验失败，拒绝启动");
  }

  const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  app.enableShutdownHooks();

  try {
    const runner = app.get(RetentionCleanupRunner);
    const summary = await runner.run();
    process.exitCode = retentionExitCode(summary);
    logger.info({ exit_code: process.exitCode }, "agentvisor-worker-cleanup 已完成一轮清理");
  } finally {
    // 关闭连接池：`app.close()` 会触发 `onModuleDestroy`。
    await app.close();
  }
}

void bootstrap().catch((error: unknown) => {
  const logger = createLogger({ service: "agentvisor-worker-cleanup" });
  logger.error(
    { message: error instanceof Error ? error.message : String(error) },
    "agentvisor-worker-cleanup 启动失败",
  );
  process.exitCode = 1;
});

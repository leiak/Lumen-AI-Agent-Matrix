import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { createJsonBodyParser, createUrlencodedBodyParser } from "./interface/body-parser";
import { loadConfig } from "@agentvisor/config";
import { createLogger } from "@agentvisor/logger";

/**
 * `agentvisor-adapter-runtime` 进程入口。
 *
 * ## 这个进程**监听 HTTP**
 *
 * 它是**内部 RPC 的服务端**（`docs/contracts/adapter-runtime.md` §2）：
 * 平台侧（`apps/api`、`apps/worker-task`）通过
 * `POST /internal/adapter-runtime/v1/invoke` 把一次适配调用交给它。
 * 所以它用的是 `NestFactory.create`（而不是 worker 的 `createApplicationContext`）。
 *
 * ## 装配顺序（**不能颠倒**）
 *
 * ```text
 * ① 请求体解析（带上限）  —— 超限由框架抛 413 → 过滤器映射成 10007
 * ② 全局异常过滤器      —— 宿主侧失败的唯一出口
 * ```
 *
 * 与 `apps/api` 的差别：**没有链路中间件**。宿主的链路标识由**平台侧**
 * 随请求带进来（请求体的 `trace` 段 + `X-Platform-Trace-Id` 头）——
 * 宿主自己另生成一套只会让两侧对不上号。
 */
async function bootstrap(): Promise<void> {
  const logger = createLogger({ service: "agentvisor-adapter-runtime" });
  const config = loadConfig();
  if (!config.ok) {
    logger.error({ issues: config.issues }, "配置校验失败");
    throw new Error("配置校验失败，拒绝启动");
  }

  // `bodyParser: false`：请求体上限来自配置（`PLATFORM_MAX_PAYLOAD_BYTES`），
  // 而不是框架硬编码的 100KB——适配调用的 `input` 段可能很大。
  const app = await NestFactory.create(AppModule, { bufferLogs: true, bodyParser: false });
  app.enableShutdownHooks();

  const limit = config.env.PLATFORM_MAX_PAYLOAD_BYTES;
  app.use(createJsonBodyParser(limit));
  app.use(createUrlencodedBodyParser(limit));

  await app.listen(config.env.HTTP_PORT, "0.0.0.0");
  logger.info({ port: config.env.HTTP_PORT }, "agentvisor-adapter-runtime 已启动");
}

void bootstrap();

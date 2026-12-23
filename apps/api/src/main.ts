import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { json, urlencoded, type NextFunction, type Request, type Response } from "express";
import { AppModule } from "./app.module";
import { loadConfig } from "@agentvisor/config";
import { createLogger } from "@agentvisor/logger";
import { PlatformExceptionFilter } from "./interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "./interface/http/request-meta.middleware";

/**
 * `agentvisor-api` 进程入口。
 *
 * 唯一业务入口（部署拓扑 §1）：对外只暴露 HTTP，业务逻辑不外泄给 worker 进程，
 * worker 通过内部 API 或数据库交互。
 *
 * ## 装配顺序（**不能颠倒**）
 *
 * ```text
 * ① 请求体解析（带上限）      —— 超限由框架抛 413 → 过滤器映射成 10007
 * ② 链路标识中间件            —— 必须在**任何**业务代码之前
 * ③ 全局异常过滤器            —— 平台侧失败的唯一出口
 * ```
 *
 * 中间件必须排在过滤器"之前"理解成"更早执行"：
 * 过滤器拼失败包络时需要 `trace_id` / `request_id`，
 * 而这两个标识是中间件生成的。中间件晚一步，失败包络就填不出标识，
 * 包络字段集就不再恒定（C-18）。
 */
async function bootstrap(): Promise<void> {
  const logger = createLogger({ service: "agentvisor-api" });
  const config = loadConfig();
  if (!config.ok) {
    logger.error({ issues: config.issues }, "配置校验失败");
    throw new Error("配置校验失败，拒绝启动");
  }

  // `bodyParser: false`：改由我们自己装，这样请求体上限来自配置
  // （`PLATFORM_MAX_PAYLOAD_BYTES`），而不是框架硬编码的 100KB。
  const app = await NestFactory.create(AppModule, { bufferLogs: true, bodyParser: false });
  app.enableShutdownHooks();

  const limit = config.env.PLATFORM_MAX_PAYLOAD_BYTES;
  app.use(json({ limit }));
  app.use(urlencoded({ extended: true, limit }));

  const metaMiddleware = new RequestMetaMiddleware();
  app.use((req: Request, res: Response, next: NextFunction) => {
    metaMiddleware.use(req, res, next);
  });

  app.useGlobalFilters(new PlatformExceptionFilter(logger));

  await app.listen(config.env.HTTP_PORT, "0.0.0.0");
  logger.info({ port: config.env.HTTP_PORT }, "agentvisor-api 已启动");
}

void bootstrap();

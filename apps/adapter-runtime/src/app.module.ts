/**
 * `adapter-runtime` 的根模块。
 *
 * 分层约束（工程规范 §2）：接口层只做路由与鉴权，用例在应用层，
 * 外部客户端在基础设施层。
 *
 * ## 为什么这个进程**不依赖** `packages/db`
 *
 * ADR-0019 §五：「`call_records` 仍然**只由 api 侧写**」——
 * 调用记录是**业务语义**（哪个租户的哪个能力被调了一次），
 * 宿主只是协议转换器，它不碰数据库、不产生 `agt_` / `call_` 标识。
 * 这也是 ADR-0019 §九的可核对断言之一。
 *
 * ## 为什么装配用**工厂**而不是 `useClass`
 *
 * 宿主的运行时对象（注册表、执行服务、流服务）带**运行期状态**：
 * 参考 Profile 只在启动时装载一次，`PLATFORM_FEATURES_ADAPTER` 关闭时
 * 干脆不装载。工厂函数让这些决定集中在一处。
 */

import { Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { loadConfig } from "@agentvisor/config";
import { createLogger } from "@agentvisor/logger";

import { AdapterHostService } from "./application/adapter-host.service";
import { assembleAdapterHost } from "./infrastructure/adapter-host.assembly";
import { AdapterRuntimeController } from "./interface/adapter-runtime.controller";
import { HealthController, ReadinessController } from "./interface/health.controller";
import { InternalTokenGuard } from "./interface/internal-token.guard";
import { PlatformExceptionFilter } from "./interface/platform-exception.filter";
import { APP_LOGGER, HOST_CONFIG, INTERNAL_TOKEN } from "./interface/tokens";

/** 宿主需要的配置。 */
interface HostConfig {
  /** 平台级开关（`PLATFORM_FEATURES_ADAPTER`）。 */
  readonly enabled: boolean;
  /** 内部令牌（`AUTH_INTERNAL_TOKEN`）。 */
  readonly internalToken: string;
}

/**
 * 读取宿主需要的配置。
 *
 * **fail fast（CF-02）**：内部令牌缺失时**立刻**抛错，而不是等到第一次
 * 内部调用才 401——那会让"平台起不来"与"令牌配错了"两件事混在一起。
 */
function readHostConfig(): HostConfig {
  const loaded = loadConfig({ strict: false });
  if (!loaded.ok) {
    throw new Error(`配置校验失败：\n${loaded.issues.join("\n")}`);
  }
  const internalToken = loaded.env.AUTH_INTERNAL_TOKEN;
  if (internalToken === undefined || internalToken.length === 0) {
    throw new Error(
      "缺少必填配置项 AUTH_INTERNAL_TOKEN（来源：密钥服务，见 docs/operations/config-env.md）",
    );
  }
  return { enabled: loaded.env.PLATFORM_FEATURES_ADAPTER, internalToken };
}

@Module({
  imports: [],
  controllers: [AdapterRuntimeController, HealthController, ReadinessController],
  providers: [
    {
      provide: APP_LOGGER,
      useFactory: () => createLogger({ service: "agentvisor-adapter-runtime" }),
    },
    { provide: HOST_CONFIG, useFactory: () => readHostConfig() },
    {
      provide: INTERNAL_TOKEN,
      useFactory: (config: HostConfig): string => config.internalToken,
      inject: [HOST_CONFIG],
    },
    {
      provide: AdapterHostService,
      useFactory: (config: HostConfig): AdapterHostService => {
        const runtime = assembleAdapterHost(config.enabled);
        return new AdapterHostService(runtime.registry, runtime.execution, runtime.stream, {
          enabled: config.enabled,
          loadErrors: runtime.loadErrors,
        });
      },
      inject: [HOST_CONFIG],
    },
    InternalTokenGuard,
    {
      provide: APP_FILTER,
      useFactory: (logger: ReturnType<typeof createLogger>): PlatformExceptionFilter =>
        new PlatformExceptionFilter(logger),
      inject: [APP_LOGGER],
    },
  ],
})
export class AppModule {}

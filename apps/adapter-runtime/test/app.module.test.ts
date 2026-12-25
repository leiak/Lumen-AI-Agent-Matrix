import { type TestingModule, Test } from "@nestjs/testing";
import { APP_FILTER } from "@nestjs/core";

import { AppModule } from "../src/app.module";
import { AdapterHostService } from "../src/application/adapter-host.service";
import { assembleAdapterHost } from "../src/infrastructure/adapter-host.assembly";
import { InternalTokenGuard } from "../src/interface/internal-token.guard";
import { PlatformExceptionFilter } from "../src/interface/platform-exception.filter";
import { APP_LOGGER, HOST_CONFIG, INTERNAL_TOKEN } from "../src/interface/tokens";

/**
 * `agentvisor-adapter-runtime` 的模块装配测试。
 *
 * ## 与其它 worker 进程的差别
 *
 * 这个进程**监听 HTTP**（它是内部 RPC 的服务端），所以这里既验证
 * "根模块能被 Nest 装配起来"，也验证"**控制器确实挂上了**"——
 * 与 worker 进程"控制器必须为空"的断言正好相反。
 *
 * ## 装配失败为什么值得单独测
 *
 * provider 工厂里的 `loadConfig()` 抛错时，Nest 会在**启动**那一刻才失败，
 * 而启动失败在容器里表现为"Pod CrashLoopBackOff"，日志里只有一句
 * "配置校验失败"。把工厂单独调一遍，就能把这类问题挡在**测试**里。
 *
 * 用例编号：TC-ADAPTER-MOD-1 ~ TC-ADAPTER-MOD-8。
 */

/**
 * 最小可用配置。
 *
 * 宿主的装配期只依赖两样东西：`AUTH_INTERNAL_TOKEN`（必填）与
 * `PLATFORM_FEATURES_ADAPTER`（默认开启）。其余全部走默认值，
 * 所以这里不需要数据库、Redis、KMS。
 */
function useTestEnv(): void {
  process.env.NODE_ENV = "test";
  process.env.AUTH_INTERNAL_TOKEN ??= "test-internal-token";
}

/** 取出一个 provider 的工厂（Nest 以 `useFactory(...deps)` 的方式调用它）。 */
function factoryOf(token: unknown): (...deps: unknown[]) => unknown {
  const providers = (Reflect.getMetadata("providers", AppModule) ?? []) as {
    provide: unknown;
    useFactory?: (...deps: unknown[]) => unknown;
  }[];
  const provider = providers.find((item) => item.provide === token);
  if (provider?.useFactory === undefined) {
    throw new Error(`找不到 provider：${String(token)}`);
  }
  return provider.useFactory;
}

/** 取出一个 provider 的注入令牌列表。 */
function injectsOf(token: unknown): unknown[] {
  const providers = (Reflect.getMetadata("providers", AppModule) ?? []) as {
    provide: unknown;
    inject?: unknown[];
  }[];
  const provider = providers.find((item) => item.provide === token);
  return provider?.inject ?? [];
}

describe("agentvisor-adapter-runtime", () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    useTestEnv();
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await moduleRef.init();
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  it("TC-ADAPTER-MOD-1：根模块可被装配（缺一个 provider 就会在这里炸）", () => {
    expect(AppModule).toBeDefined();
    expect(moduleRef).toBeDefined();
  });

  it("TC-ADAPTER-MOD-2：模块注册了三个控制器（内部 RPC + 两个探针）", () => {
    const controllers = (Reflect.getMetadata("controllers", AppModule) ?? []) as {
      name: string;
    }[];
    expect(controllers.map((item) => item.name).sort()).toEqual([
      "AdapterRuntimeController",
      "HealthController",
      "ReadinessController",
    ]);
  });

  it("TC-ADAPTER-MOD-3：宿主用例服务被装配", () => {
    expect(moduleRef.get(AdapterHostService)).toBeInstanceOf(AdapterHostService);
  });

  it("TC-ADAPTER-MOD-4：鉴权守卫与异常过滤器被装配", () => {
    expect(moduleRef.get(InternalTokenGuard)).toBeInstanceOf(InternalTokenGuard);
    // 过滤器挂在 `APP_FILTER` 上（框架按令牌取）。它是**增强器**，
    // 不进实例容器，所以只能断言"装配声明在位 + 依赖注入正确 + 工厂能造出来"。
    expect(factoryOf(APP_FILTER)).toBeInstanceOf(Function);
    expect(injectsOf(APP_FILTER)).toEqual([APP_LOGGER]);
    expect(factoryOf(APP_FILTER)({ error: () => undefined })).toBeInstanceOf(
      PlatformExceptionFilter,
    );
  });

  it("TC-ADAPTER-MOD-5：内部令牌来自配置，且**逐字**取自 AUTH_INTERNAL_TOKEN", () => {
    expect(moduleRef.get(INTERNAL_TOKEN)).toBe("test-internal-token");
  });

  it("TC-ADAPTER-MOD-6：注入令牌**稳定**（令牌改名会让 DI 静默失配）", () => {
    expect(INTERNAL_TOKEN).toBe("AGENTVISOR_ADAPTER_INTERNAL_TOKEN");
    expect(HOST_CONFIG).toBe("AGENTVISOR_ADAPTER_HOST_CONFIG");
    expect(APP_LOGGER).toBe("AGENTVISOR_ADAPTER_APP_LOGGER");
    expect(injectsOf(AdapterHostService)).toEqual([HOST_CONFIG]);
    expect(injectsOf(INTERNAL_TOKEN)).toEqual([HOST_CONFIG]);
  });

  it("TC-ADAPTER-MOD-7：能力开关关闭时装配**不装载**任何 Profile", () => {
    const runtime = assembleAdapterHost(false);
    expect(runtime.registry.list()).toEqual([]);
    expect(runtime.loadErrors).toEqual([]);
  });

  it("TC-ADAPTER-MOD-8：能力开关开启时装配**装载**参考 Profile", () => {
    const runtime = assembleAdapterHost(true);
    expect(
      runtime.registry
        .list()
        .map((profile) => profile.id)
        .sort(),
    ).toEqual(["legacy-rest", "openai-compat"]);
    expect(runtime.loadErrors).toEqual([]);
  });
});

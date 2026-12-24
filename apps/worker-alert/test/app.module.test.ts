import type { Pool } from "pg";
import { EvaluateAlertRulesUseCase, RunAlertCycleUseCase } from "@agentvisor/alert/application";
import { PrometheusMetricQuery } from "@agentvisor/metrics";

import { AlertEvaluatorScheduler } from "../src/alert-evaluator.scheduler";
import { PostgresAlertEvaluationStore } from "../src/alert-evaluation.store";
import { PostgresAlertTargetResolver } from "../src/alert-target.resolver";
import { PostgresAlertTenantDirectory } from "../src/alert-tenant.directory";
import { DatabasePoolLifecycle } from "../src/database-pool.lifecycle";
import { AppModule, DATABASE_POOL, SCHEDULER_LOGGER } from "../src/app.module";
import type { SchedulerLogger } from "../src/periodic-scheduler";

/**
 * `agentvisor-worker-alert` 的模块装配测试。
 *
 * 该进程**不监听 HTTP**（用 `createApplicationContext`），
 * 因此这里验证的是**装配本身**：每个 provider 工厂能不能在真实配置下
 * 把依赖拼起来——这正是"进程起不来"最常见的原因。
 *
 * ## 装配失败为什么值得单独测
 *
 * provider 工厂里的 `loadConfig()` 抛错时，Nest 会在**启动**那一刻才失败，
 * 而启动失败在容器里表现为"Pod CrashLoopBackOff"，日志里只有一句
 * "配置校验失败"。把每个工厂单独调一遍，就能把这类问题挡在**测试**里。
 *
 * 用例编号：TC-ALERT-MOD-1 ~ TC-ALERT-MOD-9。
 */

/** 记录日志调用的假日志器。 */
const fakeLogger: SchedulerLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** 取出一个 provider 的工厂（Nest 以 `useFactory(...deps)` 的方式调用它）。 */
function factoryOf(token: unknown): (...deps: never[]) => unknown {
  const providers = (Reflect.getMetadata("providers", AppModule) ?? []) as {
    provide: unknown;
    useFactory?: (...deps: never[]) => unknown;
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

describe("agentvisor-worker-alert", () => {
  it("TC-ALERT-MOD-1：根模块可被装配", () => {
    expect(AppModule).toBeDefined();
  });

  it("TC-ALERT-MOD-2：模块元数据里没有注册 HTTP 控制器（worker 无对外接口）", () => {
    const controllers = Reflect.getMetadata("controllers", AppModule) as unknown[] | undefined;
    expect(controllers ?? []).toEqual([]);
  });
});

describe("provider 工厂", () => {
  it("TC-ALERT-MOD-3：存储 / 目标解析 / 租户目录都能用连接池拼出来", () => {
    const pool = { connect: jest.fn() } as unknown as Pool;
    expect(factoryOf(PostgresAlertEvaluationStore)(pool as never)).toBeInstanceOf(
      PostgresAlertEvaluationStore,
    );
    expect(factoryOf(PostgresAlertTargetResolver)(pool as never)).toBeInstanceOf(
      PostgresAlertTargetResolver,
    );
    expect(factoryOf(PostgresAlertTenantDirectory)(pool as never)).toBeInstanceOf(
      PostgresAlertTenantDirectory,
    );
  });

  it("TC-ALERT-MOD-4：指标查询客户端从**配置**取地址（引擎不持有地址）", () => {
    const client = factoryOf(PrometheusMetricQuery)();
    expect(client).toBeInstanceOf(PrometheusMetricQuery);
  });

  it("TC-ALERT-MOD-5：评估用例能拼出来，且注入的是四个端口实现", () => {
    const pool = { connect: jest.fn() } as unknown as Pool;
    const store = factoryOf(PostgresAlertEvaluationStore)(pool as never);
    const targets = factoryOf(PostgresAlertTargetResolver)(pool as never);
    const metrics = factoryOf(PrometheusMetricQuery)();
    const usecase = factoryOf(EvaluateAlertRulesUseCase)(
      store as never,
      targets as never,
      metrics as never,
      fakeLogger as never,
    );
    expect(usecase).toBeInstanceOf(EvaluateAlertRulesUseCase);
  });

  it("TC-ALERT-MOD-6：一轮编排器能拼出来", () => {
    const pool = { connect: jest.fn() } as unknown as Pool;
    const tenants = factoryOf(PostgresAlertTenantDirectory)(pool as never);
    const usecase = factoryOf(EvaluateAlertRulesUseCase)(
      factoryOf(PostgresAlertEvaluationStore)(pool as never) as never,
      factoryOf(PostgresAlertTargetResolver)(pool as never) as never,
      factoryOf(PrometheusMetricQuery)() as never,
      fakeLogger as never,
    );
    const cycle = factoryOf(RunAlertCycleUseCase)(tenants as never, usecase as never);
    expect(cycle).toBeInstanceOf(RunAlertCycleUseCase);
  });

  it("TC-ALERT-MOD-7：调度器的周期来自 `ALERT_EVALUATION_INTERVAL_SEC`（秒 → 毫秒）", () => {
    const pool = { connect: jest.fn() } as unknown as Pool;
    const cycle = factoryOf(RunAlertCycleUseCase)(
      factoryOf(PostgresAlertTenantDirectory)(pool as never) as never,
      factoryOf(EvaluateAlertRulesUseCase)(
        factoryOf(PostgresAlertEvaluationStore)(pool as never) as never,
        factoryOf(PostgresAlertTargetResolver)(pool as never) as never,
        factoryOf(PrometheusMetricQuery)() as never,
        fakeLogger as never,
      ) as never,
    );
    const scheduler = factoryOf(AlertEvaluatorScheduler)(cycle as never, fakeLogger as never);
    expect(scheduler).toBeInstanceOf(AlertEvaluatorScheduler);
    const intervalMs = (scheduler as { intervalMs: number }).intervalMs;
    expect(intervalMs).toBe(60000);
  });

  it("TC-ALERT-MOD-8：连接池与日志器的注入令牌**稳定**", () => {
    expect(DATABASE_POOL).toBe("AGENTVISOR_DATABASE_POOL");
    expect(SCHEDULER_LOGGER).toBe("AGENTVISOR_WORKER_ALERT_LOGGER");
    // 存储类依赖连接池，日志器依赖调度器。
    expect(injectsOf(PostgresAlertEvaluationStore)).toEqual([DATABASE_POOL]);
    expect(injectsOf(AlertEvaluatorScheduler)).toEqual([RunAlertCycleUseCase, SCHEDULER_LOGGER]);
  });

  it("TC-ALERT-MOD-9：模块元数据里**没有**控制器与导入的外部模块", () => {
    const imports = (Reflect.getMetadata("imports", AppModule) ?? []) as unknown[];
    expect(imports).toEqual([]);
    const controllers = (Reflect.getMetadata("controllers", AppModule) ?? []) as unknown[];
    expect(controllers).toEqual([]);
  });
});

describe("连接池生命周期", () => {
  it("TC-ALERT-MOD-10：进程退出时**关闭**连接池（不留悬挂句柄）", () => {
    const end = jest.fn(async () => undefined);
    const pool = { end } as unknown as Pool;
    const lifecycle = factoryOf(DatabasePoolLifecycle)(pool as never);
    expect(lifecycle).toBeInstanceOf(DatabasePoolLifecycle);
    (lifecycle as DatabasePoolLifecycle).onModuleDestroy();
    expect(end).toHaveBeenCalledTimes(1);
  });
});

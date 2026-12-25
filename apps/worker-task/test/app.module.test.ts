import { type TestingModule, Test } from "@nestjs/testing";
import type { Pool } from "pg";
import { AgentInvocationService } from "@agentvisor/agent-runtime";
import { RedisInvocationCounter } from "@agentvisor/agent-runtime/infrastructure";
import { TaskPoller } from "@agentvisor/task-runtime/application";
import {
  PostgresTaskRepository,
  TaskPollerScheduler,
  type TaskSchedulerLogger,
} from "@agentvisor/task-runtime/infrastructure";

import {
  AppModule,
  DATABASE_POOL,
  REDIS_COUNTER_CLIENT,
  SCHEDULER_LOGGER,
} from "../src/app.module";
import { DatabasePoolLifecycle } from "../src/database-pool.lifecycle";
import { RedisClientLifecycle } from "../src/redis-client.lifecycle";

/**
 * `agentvisor-worker-task` 的模块装配测试。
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
 * 用例编号：TC-TASK-MOD-1 ~ TC-TASK-MOD-12。
 */

/** 记录日志调用的假日志器。 */
const fakeLogger: TaskSchedulerLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/**
 * 最小可用配置。
 *
 * 全部依赖都是**惰性**的：`pg.Pool` 不建连接、Redis 客户端懒连接、
 * 信封加密器读主密钥文件是首次 `seal` 时的事、S3 只在上传时才发请求。
 * 所以装配测试可以指向一个**并不存在**的服务而不炸。
 */
function useTestEnv(): void {
  process.env.NODE_ENV = "test";
  // 平台内部服务间令牌（api / worker-task 装配宿主客户端时必填）。
  process.env.AUTH_INTERNAL_TOKEN ??= "test-internal-token";
  process.env.DATABASE_URL ??= "postgresql://visor_app:test@127.0.0.1:5432/agentvisor_test";
  process.env.KMS_PROVIDER ??= "local";
  process.env.KMS_LOCAL_MASTER_KEY_FILE ??= "/tmp/agentvisor-test-kek.hex";
  // S3 访问密钥在**装配期**就要校验（CF-02：fail fast）。
  process.env.S3_ACCESS_KEY_ID ??= "agentvisor";
  process.env.S3_SECRET_ACCESS_KEY ??= "agentvisor-local";
  // 轮询周期拉到 1 小时：装配测试里不该真的去轮询数据库。
  process.env["PLATFORM_TASK_POLL_INTERVAL_SEC"] ??= "3600";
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

/** 临时改一个环境变量，跑完再还原。 */
function withEnv(name: string, value: string, run: () => void): void {
  const previous = process.env[name];
  process.env[name] = value;
  try {
    run();
  } finally {
    if (previous === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = previous;
    }
  }
}

describe("agentvisor-worker-task", () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    useTestEnv();
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await moduleRef.init();
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  it("TC-TASK-MOD-1：根模块可被装配（缺一个 provider 就会在这里炸）", () => {
    expect(AppModule).toBeDefined();
    expect(moduleRef).toBeDefined();
  });

  it("TC-TASK-MOD-2：模块元数据里没有注册 HTTP 控制器（worker 无对外接口）", () => {
    const controllers = Reflect.getMetadata("controllers", AppModule) as unknown[] | undefined;
    expect(controllers ?? []).toEqual([]);
  });

  it("TC-TASK-MOD-3：轮询器的批量来自 PLATFORM_TASK_POLL_BATCH_SIZE", () => {
    const poller = moduleRef.get(TaskPoller);
    const options = (poller as unknown as { options: { batchSize: number } }).options;
    expect(options.batchSize).toBe(50);
  });

  it("TC-TASK-MOD-4：轮询周期来自 PLATFORM_TASK_POLL_INTERVAL_SEC（秒 → 毫秒）", () => {
    withEnv("PLATFORM_TASK_POLL_INTERVAL_SEC", "7", () => {
      const scheduler = factoryOf(TaskPollerScheduler)(moduleRef.get(TaskPoller), fakeLogger);
      expect((scheduler as { intervalMs: number }).intervalMs).toBe(7000);
    });
  });

  it("TC-TASK-MOD-5：轮询器**总是**启用（api 侧的开关管不到 worker）", () => {
    const scheduler = moduleRef.get(TaskPollerScheduler);
    expect(scheduler.enabled).toBe(true);
    // api 侧的开关只决定 api 进程内要不要轮询；worker 存在的意义就是轮询。
    withEnv("PLATFORM_TASK_POLLER_ENABLED", "false", () => {
      const rebuilt = factoryOf(TaskPollerScheduler)(moduleRef.get(TaskPoller), fakeLogger);
      expect((rebuilt as { enabled: boolean }).enabled).toBe(true);
    });
  });

  it("TC-TASK-MOD-6：水位计的键前缀与 api 侧一致（否则受理时加的水位永远减不掉）", () => {
    const counter = moduleRef.get(RedisInvocationCounter);
    const keyPrefix = (counter as unknown as { keyPrefix: string }).keyPrefix;
    expect(keyPrefix).toBe("visor:rl:");
  });

  it("TC-TASK-MOD-7：出向调用的应用服务被装配（它结构化满足 TaskInvocationGateway）", () => {
    expect(moduleRef.get(AgentInvocationService)).toBeInstanceOf(AgentInvocationService);
  });

  it("TC-TASK-MOD-8：任务仓储被装配", () => {
    expect(moduleRef.get(PostgresTaskRepository)).toBeInstanceOf(PostgresTaskRepository);
  });

  it("TC-TASK-MOD-9：注入令牌**稳定**", () => {
    expect(DATABASE_POOL).toBe("AGENTVISOR_DATABASE_POOL");
    expect(SCHEDULER_LOGGER).toBe("AGENTVISOR_WORKER_TASK_LOGGER");
    expect(REDIS_COUNTER_CLIENT).toBe("AGENTVISOR_REDIS_COUNTER_CLIENT");
    expect(injectsOf(PostgresTaskRepository)).toEqual([DATABASE_POOL]);
    expect(injectsOf(TaskPollerScheduler)).toEqual([TaskPoller, SCHEDULER_LOGGER]);
  });
});

describe("连接池生命周期", () => {
  it("TC-TASK-MOD-10：进程退出时**关闭**连接池（不留悬挂句柄）", () => {
    const end = jest.fn(async () => undefined);
    const pool = { end } as unknown as Pool;
    const lifecycle = new DatabasePoolLifecycle(pool);
    lifecycle.onModuleDestroy();
    expect(end).toHaveBeenCalledTimes(1);
  });
});

describe("Redis 客户端生命周期", () => {
  it("TC-TASK-MOD-11：客户端支持关闭时，进程退出会关掉连接", async () => {
    const disconnect = jest.fn(async () => undefined);
    const lifecycle = new RedisClientLifecycle({ disconnect } as never);
    lifecycle.onModuleDestroy();
    await Promise.resolve();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("TC-TASK-MOD-12：客户端**不支持**关闭时不报错（测试替身没有 disconnect）", () => {
    const lifecycle = new RedisClientLifecycle({} as never);
    expect(() => lifecycle.onModuleDestroy()).not.toThrow();
  });
});

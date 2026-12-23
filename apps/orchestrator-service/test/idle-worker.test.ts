/**
 * `orchestration-worker` **空转保活**的行为测试。
 *
 * ## 为什么需要这个组件
 *
 * M1 切片只落了「智能体目录 + 凭证」，**Temporal workflow / activity
 * 的注册与执行**属于 M4 切片（见 [roadmap §5](../../../docs/roadmap/roadmap.md)；
 * 编排契约见 [orchestration.md](../../../docs/contracts/orchestration.md)，
 * 引擎选型见 [ADR-0004](../../../docs/adr/0004-temporal-as-orchestration-engine.md)）。
 *
 * 但这个进程是 compose 里**声明的常驻服务**。如果它启动完就退出，
 * `docker compose ps` 显示的是 `exited (0)`——运维看到的是"服务自己退了"，
 * 真相却是"业务循环还没写"。空转保活把这个区别**显形**：
 * 进程活着、日志里明说"业务循环尚未实现"、不执行任何 workflow。
 *
 * 用例编号：TC-IDLE-WORKER-1 ~ TC-IDLE-WORKER-4（同 `worker-outbox`，
 * 见 `docs/engineering/testing/contract-testing.md` §11.7.6）。
 */

import { AppModule } from "../src/app.module";
import { IdleWorker } from "../src/idle-worker";
import type { IdleWorkerLogger } from "../src/idle-worker";

/** 记录日志调用的 logger 替身。 */
function recordingLogger(): IdleWorkerLogger & {
  infos: string[];
  warns: string[];
  debugs: string[];
} {
  const infos: string[] = [];
  const warns: string[] = [];
  const debugs: string[] = [];
  return {
    infos,
    warns,
    debugs,
    info: (payload: object): void => {
      infos.push(JSON.stringify(payload));
    },
    warn: (payload: object): void => {
      warns.push(JSON.stringify(payload));
    },
    debug: (payload: object): void => {
      debugs.push(JSON.stringify(payload));
    },
  };
}

/** 装配一份保活组件（参数与模块里保持一致）。 */
function buildWorker(logger: IdleWorkerLogger): IdleWorker {
  return new IdleWorker({
    pendingWork: "编排执行器（Temporal workflow / activity 的注册与执行）",
    milestone: "M4",
    heartbeatMs: 60_000,
    logger,
  });
}

describe("orchestration-worker 空转保活", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("TC-IDLE-WORKER-1 启动后保持事件循环存活（进程不能自己退出）", () => {
    const logger = recordingLogger();
    const worker = buildWorker(logger);

    expect(jest.getTimerCount()).toBe(0);
    worker.onModuleInit();
    // 定时器存在 = 事件循环有活干 = 进程不会以 exit 0 退出。
    expect(jest.getTimerCount()).toBe(1);
  });

  it("TC-IDLE-WORKER-2 启动时明确告警：业务循环尚未实现，且给出里程碑", () => {
    const logger = recordingLogger();
    const worker = buildWorker(logger);

    worker.onModuleInit();

    expect(logger.warns).toHaveLength(1);
    const payload = JSON.parse(logger.warns[0] as string) as Record<string, unknown>;
    expect(payload["pendingWork"]).toBe("编排执行器（Temporal workflow / activity 的注册与执行）");
    expect(payload["milestone"]).toBe("M4");
  });

  it("TC-IDLE-WORKER-3 心跳按周期打日志，载荷只含白名单字段（不夹带任何密钥材料）", () => {
    const logger = recordingLogger();
    const worker = buildWorker(logger);

    worker.onModuleInit();
    expect(logger.debugs).toHaveLength(0);

    jest.advanceTimersByTime(180_000);
    expect(logger.debugs).toHaveLength(3);

    for (const line of logger.debugs) {
      const payload = JSON.parse(line) as Record<string, unknown>;
      expect(Object.keys(payload).sort()).toEqual(["milestone", "pendingWork"]);
    }
  });

  it("TC-IDLE-WORKER-4 销毁后清掉定时器（进程退出不留悬挂句柄）", () => {
    const logger = recordingLogger();
    const worker = buildWorker(logger);

    worker.onModuleInit();
    worker.onModuleDestroy();

    expect(jest.getTimerCount()).toBe(0);
  });

  it("TC-IDLE-WORKER-5 根模块注册了保活组件（否则装配起来还是一个会立刻退出的空进程）", () => {
    const providers = Reflect.getMetadata("providers", AppModule) as
      { provide?: unknown }[] | undefined;
    const tokens = (providers ?? []).map((provider) => provider.provide);
    expect(tokens).toContain(IdleWorker);
  });
});

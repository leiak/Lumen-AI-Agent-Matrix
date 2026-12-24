/**
 * Temporal 编排引擎（`@temporalio/client` 实现）的单元测试。
 *
 * 覆盖对象：`apps/api/src/infrastructure/orchestration/temporal-orchestration-engine.ts`
 *
 * ## 为什么把整个 SDK 换成假的
 *
 * 这一层是**唯一**直接依赖 `@temporalio/client` 的地方，测的也正是它对 SDK 的
 * **用法**：连接参数怎么拼、连接什么时候建、失败怎么翻译。
 * 起一个真 Temporal 服务不现实——契约 §8.3 的 503 语义必须在单测里**可复现**，
 * 所以这里用 `jest.mock` 把 SDK 换成两个假类（`Client` / `Connection`）。
 *
 * ## 三条不可让步的语义（照抄生产文件头的注释）
 *
 *   ① 提交即返回，不等待执行；
 *   ② 失败一律翻译成 `50008`（`details.operation = "start_workflow"`）；
 *   ③ 连接是**惰性 + 单飞**的——第一次提交时才建，并发提交共享同一次建连。
 *
 * ## 用例编号
 *
 * `TC-ORC-APP-54` ~ `TC-ORC-APP-74`（本文件）。
 *
 * 编号写在**每条 `it` 的标题开头**，一条用例一个号，方便逐条追溯。
 * 同一个编号**只出现在一个文件里**——跨文件不重复，是门禁的硬要求。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import * as temporalClient from "@temporalio/client";

import type {
  OrchestrationStartRequest,
  OrchestrationWorkflowInput,
} from "../../src/application/orchestration/orchestration-engine.port";
import {
  buildTemporalOrchestrationEngine,
  TemporalOrchestrationEngine,
  type TemporalOrchestrationEngineOptions,
} from "../../src/infrastructure/orchestration/temporal-orchestration-engine";
import { FIXTURE } from "../support/fakes";

/**
 * 把 `@temporalio/client` 换成两个假类。
 *
 * 假类只做三件事：记录 `Connection.connect` 的入参、记录 `workflow.start` 的入参、
 * 返回可配置的句柄。**不做业务判断**——"该不该失败"由用例层断言回答。
 */
jest.mock("@temporalio/client", () => {
  const workflowStart = jest.fn();
  const connectionClose = jest.fn();
  const connectionConnect = jest.fn();
  const clientOptions: { connection: unknown; namespace: string }[] = [];

  class FakeClient {
    readonly workflow = { start: workflowStart };
    readonly connection = { close: connectionClose };

    constructor(options: { connection: unknown; namespace: string }) {
      clientOptions.push(options);
    }
  }

  class FakeConnection {
    static connect = connectionConnect;
  }

  return {
    Client: FakeClient,
    Connection: FakeConnection,
    __mocks: { workflowStart, connectionClose, connectionConnect, clientOptions },
  };
});

/** 假 SDK 暴露出来的记录器。 */
interface TemporalMocks {
  readonly workflowStart: jest.Mock;
  readonly connectionClose: jest.Mock;
  readonly connectionConnect: jest.Mock;
  readonly clientOptions: { connection: unknown; namespace: string }[];
}

/** 从被 mock 的模块里取记录器。 */
const temporalMocks = (temporalClient as unknown as { __mocks: TemporalMocks }).__mocks;

/** 编排 id（`orc_` + 26 位 ULID）。 */
const ORC_ID = "orc_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 执行 id（`exec_` + 26 位 ULID）。 */
const EXECUTION_ID = "exec_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

/** 一次提交的请求（形状见端口 `OrchestrationStartRequest`）。 */
const REQUEST: OrchestrationStartRequest = {
  workflow_type: "agentvisor_orchestration__v1_0",
  workflow_id: `demo__1.0.0__${EXECUTION_ID}`,
  input: {
    execution_id: EXECUTION_ID,
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    environment_id: FIXTURE.environment_id,
    orchestration_id: ORC_ID,
    dsl: {
      schema_version: "1.0",
      name: "demo",
      nodes: [],
      edges: [],
    } as unknown as OrchestrationWorkflowInput["dsl"],
    inputs: { a: 1 },
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  },
};

/** Temporal 返回的句柄。 */
const HANDLE = {
  workflowId: `demo__1.0.0__${EXECUTION_ID}`,
  firstExecutionRunId: "run_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
};

/** 造一份引擎配置。 */
function engineOptions(
  overrides: Partial<TemporalOrchestrationEngineOptions> = {},
): TemporalOrchestrationEngineOptions {
  return {
    address: "temporal.internal:7233",
    namespace: "agentvisor",
    taskQueue: "agentvisor-orchestration",
    tls: false,
    apiKey: undefined,
    clientTimeoutMs: 3_000,
    workflowTimeoutMs: 60_000,
    startTimeoutMs: 2_000,
    ...overrides,
  };
}

/** 永远不 settle 的 promise——模拟"提交已经发出，但迟迟没有回执"。 */
function neverSettled(): Promise<never> {
  return new Promise(() => undefined);
}

/**
 * 临时替换全局 `setTimeout`。
 *
 * 为什么要动它：`withTimeout` 内部就是 `setTimeout`，它有两个**只在异常环境里**
 * 才走到的分支——定时器句柄没有 `unref`（某些受限运行时），以及定时器**建不出来**。
 * 生产代码显式写了这层防御，值得覆盖。
 *
 * @param flags.delays 收集每次 `setTimeout` 的延时（毫秒）——用来断言超时默认值。
 * @param flags.withoutUnref 让返回的句柄**没有** `unref` 方法。
 * @param flags.throwOnCall 让 `setTimeout` 直接抛错（模拟定时器建不出来）。
 */
function patchSetTimeout(flags: {
  readonly delays?: number[];
  readonly withoutUnref?: boolean;
  readonly throwOnCall?: boolean;
}): { readonly restore: () => void } {
  const original = global.setTimeout;
  const delays = flags.delays ?? [];
  global.setTimeout = ((...args: any[]) => {
    if (flags.throwOnCall === true) {
      throw new Error("timer unavailable");
    }
    const delay = args[1];
    if (typeof delay === "number") {
      delays.push(delay);
    }
    const handle = (original as any)(...args);
    if (flags.withoutUnref === true) {
      (handle as unknown as { unref?: () => void }).unref = undefined;
    }
    return handle;
  }) as unknown as typeof global.setTimeout;
  return {
    restore: () => {
      global.setTimeout = original;
    },
  };
}

describe("编排引擎（Temporal）", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    temporalMocks.clientOptions.length = 0;
    temporalMocks.connectionConnect.mockResolvedValue({});
    temporalMocks.connectionClose.mockResolvedValue(undefined);
    temporalMocks.workflowStart.mockResolvedValue(HANDLE);
  });

  describe("提交", () => {
    it("TC-ORC-APP-54 提交成功 → 返回 workflow_id / run_id（取自 Temporal 的句柄）", async () => {
      const engine = new TemporalOrchestrationEngine(engineOptions());

      const result = await engine.start(REQUEST);

      expect(result).toEqual({
        workflow_id: HANDLE.workflowId,
        run_id: HANDLE.firstExecutionRunId,
      });
      expect(temporalMocks.workflowStart).toHaveBeenCalledTimes(1);
    });

    it("TC-ORC-APP-55 建连失败 → 50008，且不发出提交", async () => {
      temporalMocks.connectionConnect.mockRejectedValue(new Error("ECONNREFUSED"));
      const engine = new TemporalOrchestrationEngine(engineOptions());

      const error = await engine.start(REQUEST).catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.TEMPORAL_UNAVAILABLE,
        details: { operation: "start_workflow" },
      });
      expect(temporalMocks.workflowStart).not.toHaveBeenCalled();
    });

    it("TC-ORC-APP-56 Temporal 拒绝这次提交 → 50008（失败一律同一句话）", async () => {
      temporalMocks.workflowStart.mockRejectedValue(
        new Error("workflow type agentvisor_orchestration__v1_0 is not registered"),
      );
      const engine = new TemporalOrchestrationEngine(engineOptions());

      const error = await engine.start(REQUEST).catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.TEMPORAL_UNAVAILABLE,
        details: { operation: "start_workflow" },
      });
    });

    it("TC-ORC-APP-57 迟迟拿不到回执 → 超时也报 50008（底层提交不取消）", async () => {
      temporalMocks.workflowStart.mockReturnValue(neverSettled());
      const engine = new TemporalOrchestrationEngine(engineOptions({ startTimeoutMs: 20 }));

      const error = await engine.start(REQUEST).catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: ERROR_CODES.TEMPORAL_UNAVAILABLE,
        details: { operation: "start_workflow" },
      });
    });
  });

  describe("连接的惰性与单飞", () => {
    it("TC-ORC-APP-58 第二次提交复用同一个连接（不重复建连）", async () => {
      const engine = new TemporalOrchestrationEngine(engineOptions());

      await engine.start(REQUEST);
      await engine.start(REQUEST);

      expect(temporalMocks.connectionConnect).toHaveBeenCalledTimes(1);
      expect(temporalMocks.clientOptions).toHaveLength(1);
    });

    it("TC-ORC-APP-59 并发提交共享同一次建连（挡住「连接风暴」）", async () => {
      const engine = new TemporalOrchestrationEngine(engineOptions());

      const [first, second] = await Promise.all([engine.start(REQUEST), engine.start(REQUEST)]);

      expect(temporalMocks.connectionConnect).toHaveBeenCalledTimes(1);
      expect(first).toEqual(second);
    });

    it("TC-ORC-APP-60 close() 关掉连接并清空客户端", async () => {
      const engine = new TemporalOrchestrationEngine(engineOptions());
      await engine.start(REQUEST);

      await engine.close();

      expect(temporalMocks.connectionClose).toHaveBeenCalledTimes(1);
    });

    it("TC-ORC-APP-61 从未连过就 close() → 空操作（没有连接可关）", async () => {
      const engine = new TemporalOrchestrationEngine(engineOptions());

      await engine.close();

      expect(temporalMocks.connectionClose).not.toHaveBeenCalled();
    });

    it("TC-ORC-APP-62 close() 之后再提交 → 重新建连（进程复用场景）", async () => {
      const engine = new TemporalOrchestrationEngine(engineOptions());
      await engine.start(REQUEST);
      await engine.close();

      await engine.start(REQUEST);

      expect(temporalMocks.connectionConnect).toHaveBeenCalledTimes(2);
      expect(temporalMocks.connectionClose).toHaveBeenCalledTimes(1);
    });
  });

  describe("连接参数", () => {
    it("TC-ORC-APP-63 开了 TLS → 连接参数带 tls: true", async () => {
      const engine = new TemporalOrchestrationEngine(engineOptions({ tls: true }));

      await engine.start(REQUEST);

      expect(temporalMocks.connectionConnect.mock.calls[0]?.[0]).toMatchObject({ tls: true });
    });

    it("TC-ORC-APP-64 没开 TLS → 连接参数**不带** tls（不传 false）", async () => {
      const engine = new TemporalOrchestrationEngine(engineOptions({ tls: false }));

      await engine.start(REQUEST);

      const options = temporalMocks.connectionConnect.mock.calls[0]?.[0] as {
        tls?: boolean;
      };
      expect(options.tls).toBeUndefined();
    });

    it("TC-ORC-APP-65 配了 API Key → 连接参数带 apiKey（云托管 Temporal）", async () => {
      const engine = new TemporalOrchestrationEngine(engineOptions({ apiKey: "secret-key" }));

      await engine.start(REQUEST);

      expect(temporalMocks.connectionConnect.mock.calls[0]?.[0]).toMatchObject({
        apiKey: "secret-key",
      });
    });

    it("TC-ORC-APP-66 没配 API Key → 连接参数不带 apiKey", async () => {
      const engine = new TemporalOrchestrationEngine(engineOptions({ apiKey: undefined }));

      await engine.start(REQUEST);

      const options = temporalMocks.connectionConnect.mock.calls[0]?.[0] as {
        apiKey?: string;
      };
      expect(options.apiKey).toBeUndefined();
    });

    it("TC-ORC-APP-67 地址与建连超时按配置传给 SDK", async () => {
      const engine = new TemporalOrchestrationEngine(
        engineOptions({ address: "temporal.example:7233", clientTimeoutMs: 1_500 }),
      );

      await engine.start(REQUEST);

      expect(temporalMocks.connectionConnect.mock.calls[0]?.[0]).toMatchObject({
        address: "temporal.example:7233",
        connectTimeout: 1_500,
      });
    });
  });

  describe("提交参数", () => {
    it("TC-ORC-APP-68 工作流类型 / workflowId / 任务队列 / 入参原样传给 Temporal", async () => {
      const engine = new TemporalOrchestrationEngine(
        engineOptions({ taskQueue: "queue-demo", workflowTimeoutMs: 12_345 }),
      );

      await engine.start(REQUEST);

      const call = temporalMocks.workflowStart.mock.calls[0] as [string, Record<string, unknown>];
      expect(call[0]).toBe("agentvisor_orchestration__v1_0");
      expect(call[1]).toMatchObject({
        workflowId: REQUEST.workflow_id,
        taskQueue: "queue-demo",
        workflowExecutionTimeout: 12_345,
      });
      expect(call[1]?.args).toEqual([REQUEST.input]);
    });

    it("TC-ORC-APP-69 命名空间传给 Client（决定 workflow 落在哪个 namespace）", async () => {
      const engine = new TemporalOrchestrationEngine(
        engineOptions({ namespace: "agentvisor-dev" }),
      );

      await engine.start(REQUEST);

      expect(temporalMocks.clientOptions[0]?.namespace).toBe("agentvisor-dev");
    });
  });

  describe("从配置构造", () => {
    it("TC-ORC-APP-70 显式的三个超时值原样生效", async () => {
      const engine = buildTemporalOrchestrationEngine({
        TEMPORAL_ADDRESS: "temporal.example:7233",
        TEMPORAL_NAMESPACE: "agentvisor",
        TEMPORAL_TASK_QUEUE: "agentvisor-orchestration",
        TEMPORAL_TLS: false,
        TEMPORAL_API_KEY: undefined,
        TEMPORAL_CLIENT_TIMEOUT_MS: 1_500,
        TEMPORAL_WORKFLOW_TIMEOUT_MS: 45_000,
        TEMPORAL_START_TIMEOUT_MS: 1_200,
      });
      const delays: number[] = [];
      const timer = patchSetTimeout({ delays });

      try {
        await engine.start(REQUEST);
      } finally {
        timer.restore();
      }

      expect(temporalMocks.connectionConnect.mock.calls[0]?.[0]).toMatchObject({
        connectTimeout: 1_500,
      });
      const call = temporalMocks.workflowStart.mock.calls[0] as [string, Record<string, unknown>];
      expect(call[1]).toMatchObject({ workflowExecutionTimeout: 45_000 });
      expect(delays).toContain(1_200);
    });

    it("TC-ORC-APP-71 三个超时都缺省 → 兜底成默认值", async () => {
      const engine = buildTemporalOrchestrationEngine({
        TEMPORAL_ADDRESS: "temporal.example:7233",
        TEMPORAL_NAMESPACE: "agentvisor",
        TEMPORAL_TASK_QUEUE: "agentvisor-orchestration",
        TEMPORAL_TLS: false,
        TEMPORAL_API_KEY: undefined,
        TEMPORAL_CLIENT_TIMEOUT_MS: undefined as unknown as number,
        TEMPORAL_WORKFLOW_TIMEOUT_MS: undefined as unknown as number,
        TEMPORAL_START_TIMEOUT_MS: undefined as unknown as number,
      });
      const delays: number[] = [];
      const timer = patchSetTimeout({ delays });

      try {
        await engine.start(REQUEST);
      } finally {
        timer.restore();
      }

      expect(temporalMocks.connectionConnect.mock.calls[0]?.[0]).toMatchObject({
        connectTimeout: 10_000,
      });
      const call = temporalMocks.workflowStart.mock.calls[0] as [string, Record<string, unknown>];
      expect(call[1]).toMatchObject({ workflowExecutionTimeout: 86_400_000 });
      expect(delays).toContain(10_000);
    });

    it("TC-ORC-APP-72 其余环境变量原样透传（地址 / 命名空间 / 队列 / TLS / API Key）", async () => {
      const engine = buildTemporalOrchestrationEngine({
        TEMPORAL_ADDRESS: "temporal.cloud:7233",
        TEMPORAL_NAMESPACE: "agentvisor-prod",
        TEMPORAL_TASK_QUEUE: "queue-prod",
        TEMPORAL_TLS: true,
        TEMPORAL_API_KEY: "prod-key",
        TEMPORAL_CLIENT_TIMEOUT_MS: 1_500,
        TEMPORAL_WORKFLOW_TIMEOUT_MS: 45_000,
        TEMPORAL_START_TIMEOUT_MS: 1_200,
      });

      await engine.start(REQUEST);

      expect(temporalMocks.connectionConnect.mock.calls[0]?.[0]).toMatchObject({
        address: "temporal.cloud:7233",
        tls: true,
        apiKey: "prod-key",
      });
      expect(temporalMocks.clientOptions[0]?.namespace).toBe("agentvisor-prod");
      const call = temporalMocks.workflowStart.mock.calls[0] as [string, Record<string, unknown>];
      expect(call[1]).toMatchObject({ taskQueue: "queue-prod" });
    });
  });

  describe("异常环境下的定时器", () => {
    it("TC-ORC-APP-73 定时器建不出来且提交没有回执 → 引擎不可用（内部异常不泄漏）", async () => {
      // 提交迟迟不回执 → 只能靠"超时"那条路收场；此时定时器又建不出来，
      // 于是超时信号直接变成一次失败——但对外仍然是同一句"引擎不可用"。
      temporalMocks.workflowStart.mockReturnValue(neverSettled());
      const engine = new TemporalOrchestrationEngine(engineOptions());
      const timer = patchSetTimeout({ throwOnCall: true });

      try {
        const error = await engine.start(REQUEST).catch((caught: unknown) => caught);

        expect(error).toMatchObject({
          code: ERROR_CODES.TEMPORAL_UNAVAILABLE,
          details: { operation: "start_workflow" },
        });
      } finally {
        timer.restore();
      }
    });

    it("TC-ORC-APP-74 定时器句柄没有 unref → 照样提交成功（可选调用不炸）", async () => {
      const engine = new TemporalOrchestrationEngine(engineOptions());
      const timer = patchSetTimeout({ withoutUnref: true });

      try {
        const result = await engine.start(REQUEST);

        expect(result.workflow_id).toBe(HANDLE.workflowId);
      } finally {
        timer.restore();
      }
    });
  });
});

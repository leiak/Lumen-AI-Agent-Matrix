/**
 * 编排引擎（Temporal 客户端）的 `@temporalio/client` 实现。
 *
 * 契约依据：
 *   - `docs/adr/0004-temporal-as-orchestration-engine.md`——
 *     平台只做**定义 / 校验 / 存储 / 执行态镜像展示**，执行由 Temporal 承载；
 *   - `docs/contracts/orchestration.md` §8.2（提交返回 202）、
 *     §8.3（`50008 TEMPORAL_UNAVAILABLE`，`details.operation = "start_workflow"`）；
 *   - `docs/contracts/openapi.yaml` 的 `runOrchestration`（202 / 503）；
 *   - `docs/operations/config-env.md` 的 `TEMPORAL_*` 系列。
 *
 * ## 三条不可让步的语义
 *
 * ① **提交即返回，不等待执行**——`start` 只等 Temporal 确认"已受理"，
 *    不等 workflow 跑完（ADR-0004 决策 2）。
 * ② **失败一律翻译成 `50008`**——连不上、超时、namespace 不存在、
 *    workflow type 未注册，**全都是同一件事**：编排引擎此刻不可用。
 *    平台**不做自研降级执行**（契约 §8.3）——悄悄用自己的调度器跑起来，
 *    会造出"两条执行路径语义不一致"这个经典故障源。
 * ③ **连接是惰性的**——api 进程启动时 Temporal 可能还没起来。
 *    连接在**第一次提交**时才建立，失败留给第一次请求去报 503，
 *    而不是让整个 api 进程起不来。
 */

import { Client, Connection, type ConnectionOptions } from "@temporalio/client";

import {
  temporalUnavailable,
  type OrchestrationEngine,
  type OrchestrationStartRequest,
  type OrchestrationStartResult,
  type OrchestrationWorkflowInput,
} from "../../application/orchestration/orchestration-engine.port";

/** 提交超时（毫秒）后仍未拿到 Temporal 的确认 → 视为引擎不可用。 */
const DEFAULT_START_TIMEOUT_MS = 10_000;

/** 连接超时（毫秒）——建连本身的上限。 */
const DEFAULT_CLIENT_TIMEOUT_MS = 10_000;

/** 单次执行的最长时限（毫秒）。 */
const DEFAULT_WORKFLOW_TIMEOUT_MS = 86_400_000;

/**
 * workflow 函数的类型形状。
 *
 * 只用于**类型推断**——提交时给的是 workflow **类型字符串**
 * （`agentvisor_orchestration__v<major>_<minor>`），不是函数本身。
 */
type OrchestrationWorkflowFn = (input: OrchestrationWorkflowInput) => Promise<unknown>;

/** 引擎的构造参数。 */
export interface TemporalOrchestrationEngineOptions {
  /** Temporal 服务地址（`host:port`）。 */
  readonly address: string;
  /** 命名空间。 */
  readonly namespace: string;
  /** 任务队列——必须与 worker 注册的队列一致。 */
  readonly taskQueue: string;
  /** 是否启用 TLS。 */
  readonly tls: boolean;
  /** API Key（云托管 Temporal 用；缺省表示不用）。 */
  readonly apiKey: string | undefined;
  /** 建连超时（毫秒）。 */
  readonly clientTimeoutMs: number;
  /** 单次执行的时长上限（毫秒）。 */
  readonly workflowTimeoutMs: number;
  /** 提交确认超时（毫秒）。 */
  readonly startTimeoutMs: number;
}

/**
 * 提交超时的哨兵错误。
 *
 * 用**专属类型**而不是普通 `Error`：这样 catch 分支能把它与其他异常区分开，
 * 而翻译成 `50008` 时不需要额外的信息（连接失败与超时对调用方是同一件事）。
 */
class SubmissionTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`提交编排执行超时（${timeoutMs}ms）`);
    this.name = "SubmissionTimeoutError";
  }
}

/**
 * 给一个 promise 加超时。
 *
 * 超时后**不取消**底层 promise——Temporal 的提交一旦发出就**已经生效**，
 * 强行取消只会让调用方以为"没提交"，而实际上 workflow 已经在跑了。
 * 因此这里的超时只保证**调用方及时拿到 503**，底层提交的正确性由
 * `execution_id` 与幂等键兜底。
 */
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new SubmissionTimeoutError(timeoutMs));
        }, timeoutMs);
        // 定时器不该拖住进程退出。
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export class TemporalOrchestrationEngine implements OrchestrationEngine {
  private client: Client | undefined;

  /** 正在建立中的连接——用来挡住并发提交时的"连接风暴"。 */
  private connecting: Promise<Client> | undefined;

  constructor(private readonly options: TemporalOrchestrationEngineOptions) {}

  /**
   * 提交一次执行。
   *
   * @throws 引擎不可用（连不上 / 超时 / 服务端拒绝）→ `50008`（HTTP 503）。
   */
  async start(request: OrchestrationStartRequest): Promise<OrchestrationStartResult> {
    let client: Client;
    try {
      client = await this.resolveClient();
    } catch {
      // 建连失败 → 引擎不可用（`details.operation = "start_workflow"`）。
      throw temporalUnavailable("start_workflow");
    }

    try {
      const handle = await withTimeout(
        client.workflow.start<OrchestrationWorkflowFn>(request.workflow_type, {
          workflowId: request.workflow_id,
          taskQueue: this.options.taskQueue,
          args: [request.input],
          workflowExecutionTimeout: this.options.workflowTimeoutMs,
        }),
        this.options.startTimeoutMs,
      );
      return {
        workflow_id: handle.workflowId,
        run_id: handle.firstExecutionRunId,
      };
    } catch {
      // 契约 §8.3：引擎侧的任何失败，对调用方都是同一句话——"引擎不可用"。
      throw temporalUnavailable("start_workflow");
    }
  }

  /** 关闭连接（进程退出时调用）。 */
  async close(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    this.connecting = undefined;
    if (client !== undefined) {
      await client.connection.close();
    }
  }

  /**
   * 取出（必要时建立）客户端。
   *
   * **惰性 + 单飞**：
   *
   *   - 惰性——api 进程启动时 Temporal 可能还没就绪，连接失败应当表现为
   *     **第一次提交**返回 503，而不是让整个进程起不来；
   *   - 单飞——并发提交共享**同一个**建连 promise。
   *     否则十个并发请求会建十条连接，而每条都要走一次 TLS 握手。
   */
  private async resolveClient(): Promise<Client> {
    if (this.client !== undefined) {
      return this.client;
    }
    if (this.connecting === undefined) {
      this.connecting = this.connect()
        .then((client) => {
          this.client = client;
          this.connecting = undefined;
          return client;
        })
        .catch((error: unknown) => {
          this.connecting = undefined;
          throw error;
        });
    }
    return this.connecting;
  }

  /** 建立连接与客户端。 */
  private async connect(): Promise<Client> {
    const connectionOptions: ConnectionOptions = {
      address: this.options.address,
      tls: this.options.tls ? true : undefined,
      connectTimeout: this.options.clientTimeoutMs,
      ...(this.options.apiKey === undefined ? {} : { apiKey: this.options.apiKey }),
    };
    const connection = await Connection.connect(connectionOptions);
    return new Client({ connection, namespace: this.options.namespace });
  }
}

/** 从配置构造引擎（`TEMPORAL_*` 系列，见 `docs/operations/config-env.md`）。 */
export function buildTemporalOrchestrationEngine(env: {
  TEMPORAL_ADDRESS: string;
  TEMPORAL_NAMESPACE: string;
  TEMPORAL_TASK_QUEUE: string;
  TEMPORAL_TLS: boolean;
  TEMPORAL_API_KEY?: string | undefined;
  TEMPORAL_CLIENT_TIMEOUT_MS: number;
  TEMPORAL_WORKFLOW_TIMEOUT_MS: number;
  TEMPORAL_START_TIMEOUT_MS: number;
}): TemporalOrchestrationEngine {
  return new TemporalOrchestrationEngine({
    address: env.TEMPORAL_ADDRESS,
    namespace: env.TEMPORAL_NAMESPACE,
    taskQueue: env.TEMPORAL_TASK_QUEUE,
    tls: env.TEMPORAL_TLS,
    apiKey: env.TEMPORAL_API_KEY,
    clientTimeoutMs: env.TEMPORAL_CLIENT_TIMEOUT_MS ?? DEFAULT_CLIENT_TIMEOUT_MS,
    workflowTimeoutMs: env.TEMPORAL_WORKFLOW_TIMEOUT_MS ?? DEFAULT_WORKFLOW_TIMEOUT_MS,
    startTimeoutMs: env.TEMPORAL_START_TIMEOUT_MS ?? DEFAULT_START_TIMEOUT_MS,
  });
}

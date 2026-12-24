/**
 * 编排的 **Temporal Worker** 引导。
 *
 * 契约依据：[ADR-0004](../../../docs/adr/0004-temporal-as-orchestration-engine.md)
 * （平台只做定义 / 校验 / 存储 / 执行态镜像展示，执行由 Temporal 承载）；
 * [ADR-0017](../../../docs/adr/0017-orchestration-dsl-version-and-workflow-pinning.md)
 * 决策 2（workflow type 命名）、决策 5（重放一致）。
 *
 * ## 这个 worker 认领什么
 *
 * 一个**任务队列**（`TEMPORAL_TASK_QUEUE`，缺省 `agentvisor-orchestration`）。
 * `apps/api` 提交编排时把 workflow 投递到这个队列，这里把它取回来跑。
 * 队列名是**两端唯一的握手约定**——写错的表现是"提交成功但永远不执行"，
 * 所以它来自**同一份配置**（`packages/config` 的 `TEMPORAL_*`）。
 *
 * ## 工作流代码是**打包**进去的
 *
 * Temporal 不是 `require` 你的工作流文件，而是用 webpack 把它**打成一个包**，
 * 再放进一个 V8 隔离区里跑。这样才能保证：
 *
 *   - 工作流代码**不能**碰数据库、文件系统（沙箱只认白名单模块）；
 *   - 每次重放跑的是**同一份**字节码。
 *
 * 打包也带来一条**硬约束**：工作流能 import 的东西必须是**纯的**。
 * 本仓库的做法是：
 *
 *   - 形状（Activity 的入参 / 出参）住在**纯类型**模块
 *     （`../activities/orchestration-activity-types`）；
 *   - 有副作用的实现（查库、发 HTTP）住在 Activity 实现里，**不**被工作流 import；
 *   - 共享的契约住在 `@agentvisor/protocol`（**零依赖**）。
 *
 * ## `workflowsPath` 怎么解析
 *
 * 生产跑的是编译产物（`dist/workflow/workflows.js`），
 * 开发跑的是源码（`src/workflow/workflows.ts`）。
 * 两者由**同一个相对路径** `../workflow/workflows` 决定——
 * 这里先找 `.js`（编译产物），找不到再找 `.ts`（源码，让 Temporal 的
 * webpack 用 swc 直接编译 TS）。
 *
 * 找不到就**炸**：一个指向空路径的 worker 会启动成功、然后**静默地**
 * 什么都不干——那是最难排查的一类故障。
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

import { NativeConnection, Worker } from "@temporalio/worker";

import type { OrchestrationActivities } from "../activities/orchestration-activity-types";
import { assertOrchestrationWorkflowRegistry } from "../workflow/workflow-registry";

/** Worker 的装配参数。 */
export interface OrchestrationWorkerOptions {
  /** Temporal 服务地址（`host:port`）。 */
  readonly address: string;
  /** 命名空间。 */
  readonly namespace: string;
  /** 任务队列（必须与提交侧一致）。 */
  readonly taskQueue: string;
  /** 是否启用 TLS。 */
  readonly tls: boolean;
  /** API Key（云托管 Temporal 用；缺省表示不用）。 */
  readonly apiKey: string | undefined;
  /** Activity 实现。 */
  readonly activities: OrchestrationActivities;
}

/**
 * 编排 worker（一次进程一个实例）。
 *
 * ## 为什么它**不是** NestJS 的 provider
 *
 * worker 的生命周期与 Nest 的模块生命周期**不一样**：worker 要在**后台**
 * 长期轮询，而 Nest 的 `onModuleInit` 是**同步**的。
 * 把 `worker.run()`（一个永不 resolve 的 promise）塞进 `onModuleInit`
 * 会把 Nest 的启动**卡死**。
 *
 * 所以：worker 由 `main.ts` 显式启动与关闭，Nest 只负责**依赖装配**
 * （连接池、仓储、Activity 实现）。
 */
export class OrchestrationTemporalWorker {
  /** `run()` 的 promise——轮询期间**永不 resolve**。 */
  private running: Promise<void> | undefined;

  private constructor(
    private readonly connection: NativeConnection,
    private readonly worker: Worker,
  ) {}

  /**
   * 建立连接并**创建** worker（还不开始轮询）。
   *
   * @throws 注册表守卫不通过 / 连不上 Temporal / 打包工作流失败。
   */
  static async create(options: OrchestrationWorkerOptions): Promise<OrchestrationTemporalWorker> {
    // 守卫先行：注册表不对就别去连 Temporal——连上了也是白连。
    assertOrchestrationWorkflowRegistry();

    const connection = await NativeConnection.connect({
      address: options.address,
      tls: options.tls ? true : undefined,
      ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
    });

    try {
      const worker = await Worker.create({
        connection,
        namespace: options.namespace,
        taskQueue: options.taskQueue,
        workflowsPath: resolveWorkflowsPath(),
        activities: options.activities,
      });
      return new OrchestrationTemporalWorker(connection, worker);
    } catch (error) {
      // 建 worker 失败时连接不能泄漏——否则进程会带着一条挂着的 gRPC 连接退出。
      await connection.close();
      throw error;
    }
  }

  /** 开始轮询（永不 resolve——直到进程被关停）。 */
  async run(): Promise<void> {
    this.running = this.worker.run();
    await this.running;
  }

  /**
   * 关停（先停轮询，再关连接——顺序反了会抛 `IllegalStateError`）。
   *
   * `Worker.shutdown()` 只**发起**关停（它是 `void`），真正停下来要等
   * `run()` 那个 promise resolve——所以这里等的是 `run()`，不是 `shutdown()`。
   */
  async shutdown(): Promise<void> {
    this.worker.shutdown();
    await this.running?.catch(() => undefined);
    this.running = undefined;
    await this.connection.close();
  }
}

/**
 * 解析工作流入口模块的路径。
 *
 * 先找编译产物（`.js`），再找源码（`.ts`）。
 *
 * @throws 两个候选都不存在时抛错（worker 必须**确定**知道自己跑什么）。
 */
export function resolveWorkflowsPath(baseDir: string = __dirname): string {
  const candidates = [
    join(baseDir, "..", "workflow", "workflows.js"),
    join(baseDir, "..", "workflow", "workflows.ts"),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found === undefined) {
    throw new Error(
      `找不到工作流入口模块（候选：${candidates.join("、")}）。` +
        "编排 worker 没有它就只是一个空转的进程。",
    );
  }
  return found;
}

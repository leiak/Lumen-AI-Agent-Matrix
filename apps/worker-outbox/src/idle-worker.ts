/**
 * **空转保活**（Idle Worker）——业务循环尚未实现时的显式占位。
 *
 * ## 它解决什么
 *
 * `worker-outbox` 是 compose 里**声明的常驻服务**，但它真正要做的
 * 「从 `event_outbox` 取事件 → 投递到事件总线 → 标记已投递」
 * 属于 **M4** 切片（见 [roadmap §5](../../../docs/roadmap/roadmap.md)；
 * 语义见 [冲突裁决台账 C-58](../../../docs/conflict-ledger.md)）。
 *
 * 在那之前，这个进程只有两种可能的命运：
 *
 * - **启动完就退出**（`exited (0)`）——运维看到的是"服务自己退了"，
 *   而真相是"业务循环还没写"。容器编排也会误判成"进程正常结束"；
 * - **假装自己在干活**——更糟：没有日志、没有依据，
 *   排障时无从判断"是没事件"还是"根本没在轮询"。
 *
 * 空转保活取**第三种**：进程**活着**，启动时明确告警
 * 「业务循环尚未实现（归属 M4）」，随后按心跳打日志。
 * 它**不投递任何事件**、**不碰任何数据**——这是它唯一能保证的事。
 *
 * ## 为什么每个 app 一份，而不是放进 packages/
 *
 * 工程规范 ES-04 禁止 `apps/` 之间互相依赖，所以"两个 app 共用一份代码"
 * 只能上提到 `packages/`。但当前只有两个进程需要它（`worker-outbox`、
 * `orchestration-worker`），为了一处 40 行的类新增一个发布单元，
 * 代价（包清单、tsconfig 路径、jest 映射、文档表格）大于收益。
 * 等第三个 worker 需要时再上提为 `packages/worker-runtime`——
 * 届时这是一次**纯搬迁**，不改调用方语义。
 */

/** 空转保活用到的最小日志接口（结构化日志由 `@agentvisor/logger` 提供）。 */
export interface IdleWorkerLogger {
  info(payload: object, message?: string): void;
  warn(payload: object, message?: string): void;
  debug(payload: object, message?: string): void;
}

/** 空转保活的装配参数。 */
export interface IdleWorkerOptions {
  /** 尚未实现的那件事（人话描述，会进日志）。 */
  readonly pendingWork: string;
  /** 这件事归属的里程碑（如 `M4`）——日志里要能查到"什么时候做"。 */
  readonly milestone: string;
  /** 心跳间隔（毫秒）。 */
  readonly heartbeatMs: number;
  /** 日志器。 */
  readonly logger: IdleWorkerLogger;
}

export class IdleWorker {
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly options: IdleWorkerOptions) {}

  /** 进程启动后：告警一次，然后进入心跳。 */
  onModuleInit(): void {
    const { pendingWork, milestone, logger } = this.options;
    // 载荷**只有**这两个键：日志会被 Loki 长期留存，
    // 里面不能夹带任何环境信息、连接串或密钥材料（ES-61）。
    const payload = { pendingWork, milestone };
    logger.warn(payload, "业务循环尚未实现，本进程只保持存活（不投递、不改数据）");
    this.timer = setInterval(() => {
      logger.debug(payload, "空转保活心跳");
    }, this.options.heartbeatMs);
  }

  /** 进程退出前：清掉定时器，不留悬挂句柄。 */
  onModuleDestroy(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}

/**
 * 保留期清理的**进程侧驱动器**。
 *
 * ## 为什么要有这一层
 *
 * `RunRetentionCleanupUseCase` 只管"一轮清理做了什么"，
 * 不管"结果怎么讲给运维听"。这一层负责把用例的结果翻译成：
 *
 *   - **结构化日志**（成功一行汇总 + 每个失败项一行告警）；
 *   - **退出码**（有失败项 → 退出码 1，让 CronJob 把这次运行标成失败）。
 *
 * ## 退出码为什么重要
 *
 * 清理是**批量删数据**的动作。一次"部分失败"如果被当成成功，
 * 运维就永远不知道有数据没被清掉——而保留期超期是要被审计的。
 * 所以这里的规则很硬：**有任何一项失败，整个进程以 1 退出**。
 * 已经删掉的行不会因为退出码而回滚（按批提交，见文档 §4.1「事务」行），
 * 下一次运行会接着清——清理本身是幂等的。
 *
 * 契约依据：`docs/security/data-retention-and-masking.md` §4.1 / §4.3 / §6、
 * `docs/engineering/deployment-topology.md`（CronJob 的失败语义）。
 */

import type {
  RetentionCleanupSummary,
  RunRetentionCleanupUseCase,
} from "@agentvisor/retention/application";

/** 运行器用到的日志接口（与 pino 的 `Logger` 结构兼容，便于测试注入假实现）。 */
export interface RetentionRunnerLogger {
  /** 正常信息。 */
  info(payload: Record<string, unknown>, message: string): void;
  /** 警告（单表失败但整轮仍在继续）。 */
  warn(payload: Record<string, unknown>, message: string): void;
}

/**
 * 由一轮清理的结果决定进程退出码。
 *
 * 0 = 全部成功；1 = 有失败项。
 *
 * 单独抽成函数（而不是写在 `main.ts` 里）是为了让这条规则**可测**——
 * `main.ts` 不计入覆盖率（ES-43），规则本身却必须被测试覆盖。
 */
export function retentionExitCode(summary: RetentionCleanupSummary): 0 | 1 {
  return summary.failures.length > 0 ? 1 : 0;
}

/** 驱动一轮保留期清理。 */
export class RetentionCleanupRunner {
  constructor(
    private readonly cleanup: RunRetentionCleanupUseCase,
    private readonly logger: RetentionRunnerLogger,
  ) {}

  /**
   * 跑一轮清理并记录结果。
   *
   * @param now 基准时刻（注入，便于测试与回放）。
   *
   * @returns 本轮汇总。
   * @throws 用例抛出的异常（保留期策略读不出来等**整轮性**失败）——
   *         那类失败不能被吞掉，必须让进程以失败告终。
   */
  async run(now: Date = new Date()): Promise<RetentionCleanupSummary> {
    const summary = await this.cleanup.run(now);

    for (const failure of summary.failures) {
      this.logger.warn(
        {
          tenant_id: failure.tenant_id,
          table: failure.table,
          message: failure.message,
        },
        "保留期清理项失败",
      );
    }

    this.logger.info(
      {
        tenants: summary.tenants,
        deleted: summary.deleted,
        tables: summary.tables.length,
        failures: summary.failures.length,
      },
      "保留期清理完成",
    );

    return summary;
  }
}

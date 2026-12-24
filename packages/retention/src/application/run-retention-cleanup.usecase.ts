/**
 * 保留期清理的**编排用例**：一轮清理跑完发生了什么。
 *
 * 契约依据：
 *   - `docs/security/data-retention-and-masking.md` §4.1（通用规则）、
 *     §4.2（各表的清理语句形态）、§4.3（清理作业骨架）、§6（自检清单）；
 *   - `docs/adr/0010-event-outbox-and-data-lifecycle.md` §4（清理作业必须幂等、
 *     按 `tenant_id` 分批以避开长事务与 RLS 下的全表锁）；
 *   - `docs/conflict-ledger.md`（DM-01 / DM-13 / DM-14 / DM-15）。
 *
 * ## 一轮里发生了什么
 *
 * ```text
 *   读保留期策略 → 枚举租户
 *     → 逐租户：逐目标表：分批删除 → 写一条清理审计
 * ```
 *
 * ## 三条纪律
 *
 *   ① **保留期不硬编码**：策略来自 `platform_settings.retention.default`，
 *      读不到 / 不合法就**整轮失败**——带着猜出来的天数去删数据，
 *      比不删更危险；
 *   ② **逐租户隔离**：一个租户的一张表失败，不影响其他租户与表；
 *   ③ **零行也写审计**：DM-15——"作业没跑"与"确实没数据"必须能区分开。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import { CLEANUP_TARGETS, resolveCutoff } from "../domain/cleanup-target";
import type { CleanupTarget } from "../domain/cleanup-target";
import type { RetentionAuditWriter } from "./retention-audit.port";
import type { RetentionTenantDirectory } from "./retention-tenant-directory.port";
import type { RetentionCleanupRepository } from "./retention-cleanup.port";
import type { RetentionSettingsRepository } from "./retention-settings.port";

/** worker 的主体标识（审计与日志里用它区分"机器行为"）。 */
export const RETENTION_WORKER_SUBJECT = "worker-cleanup";

/** 一次清理失败的记录。 */
export interface RetentionCleanupFailure {
  /** 失败的租户。 */
  readonly tenant_id: string;
  /** 失败的表。 */
  readonly table: string;
  /** 失败原因（人类可读，不含敏感信息）。 */
  readonly message: string;
}

/** 一张表的清理结果（全租户合计）。 */
export interface RetentionCleanupTableResult {
  /** 表名。 */
  readonly table: string;
  /** 删除行数（全租户合计）。 */
  readonly deleted: number;
}

/** 一轮清理的汇总。 */
export interface RetentionCleanupSummary {
  /** 本轮覆盖的租户数。 */
  readonly tenants: number;
  /** 本轮删除的总行数。 */
  readonly deleted: number;
  /** 逐表结果。 */
  readonly tables: readonly RetentionCleanupTableResult[];
  /** 失败项（其余不受影响）。 */
  readonly failures: readonly RetentionCleanupFailure[];
}

/** 用例的可调参数。 */
export interface RetentionCleanupOptions {
  /** 每批最多删除多少行（默认 10000，与文档 §4.3 骨架一致）。 */
  readonly batchSize?: number;
}

/** 默认批量大小。 */
export const DEFAULT_CLEANUP_BATCH_SIZE = 10_000;

/**
 * 造一个清理作业用的请求上下文。
 *
 * `principal_type` 恒为 `internal`——它没有用户、没有角色，
 * 权限靠"它只能被进程内部调用"保证，而不是靠权限点。
 */
export function internalRetentionContext(tenantId: string): RequestContext {
  return {
    tenant_id: tenantId,
    project_id: "",
    subject: RETENTION_WORKER_SUBJECT,
    principal_type: "internal",
    roles: [],
    trace_id: "tr_worker_cleanup",
    request_id: "req_worker_cleanup",
  };
}

/** 一轮保留期清理的编排器。 */
export class RunRetentionCleanupUseCase {
  private readonly batchSize: number;

  constructor(
    private readonly settings: RetentionSettingsRepository,
    private readonly tenants: RetentionTenantDirectory,
    private readonly cleanup: RetentionCleanupRepository,
    private readonly audit: RetentionAuditWriter,
    options: RetentionCleanupOptions = {},
  ) {
    this.batchSize = options.batchSize ?? DEFAULT_CLEANUP_BATCH_SIZE;
    if (!Number.isInteger(this.batchSize) || this.batchSize < 1) {
      throw new Error(`清理批量大小必须是 ≥ 1 的整数，实际是：${String(this.batchSize)}`);
    }
  }

  /**
   * 跑一轮清理。
   *
   * @param now 基准时刻（注入，便于测试与回放）；默认取平台当前时间。
   *
   * @throws PlatformError 保留期策略读不出来 / 不合法，或租户名录读不出来——
   *         这两种情况下整轮都做不了，异常**向上抛**（不吞）。
   */
  async run(now: Date = new Date()): Promise<RetentionCleanupSummary> {
    // ① 保留期策略：读不到或不合法 → 整轮失败（绝不用猜出来的天数去删数据）。
    const policy = await this.settings.loadPolicy(internalRetentionContext(""));

    // ② 租户名录：跨租户只读枚举（`tenants` 表不在 RLS 列表内）。
    const tenantIds = await this.tenants.listTenantIds(internalRetentionContext(""));

    const perTable = new Map<string, number>();
    const failures: RetentionCleanupFailure[] = [];
    let deleted = 0;

    // ③ 逐租户、逐表清理。
    for (const tenantId of tenantIds) {
      const ctx = internalRetentionContext(tenantId);
      for (const target of CLEANUP_TARGETS) {
        try {
          const count = await this.cleanupTarget(ctx, target, policy, now);
          deleted += count;
          perTable.set(target.id, (perTable.get(target.id) ?? 0) + count);
        } catch (error) {
          // 一个租户的一张表失败，不影响其它租户与其它表。
          failures.push({
            tenant_id: tenantId,
            table: target.id,
            message: describeError(error),
          });
        }
      }
    }

    return {
      tenants: tenantIds.length,
      deleted,
      tables: CLEANUP_TARGETS.map((target) => ({
        table: target.id,
        deleted: perTable.get(target.id) ?? 0,
      })),
      failures,
    };
  }

  /**
   * 清理**一个租户的一张表**：分批删除，然后写一条审计。
   *
   * 审计在删除**全部成功之后**写：中途失败时写"删了 N 行"是不准确的，
   * 而写"删了 0 行"又会把"失败"伪装成"没数据"。失败的项由汇总里的
   * `failures` 记录，运维看得见。
   */
  private async cleanupTarget(
    ctx: RequestContext,
    target: CleanupTarget,
    policy: Parameters<typeof resolveCutoff>[1],
    now: Date,
  ): Promise<number> {
    const cutoff = target.expiry === "orphan" ? undefined : resolveCutoff(target, policy, now);

    let deleted = 0;
    for (;;) {
      const count = await this.cleanup.deleteBatch(ctx, target, cutoff, this.batchSize);
      deleted += count;
      // 不足一批 = 没有更多数据了。
      if (count < this.batchSize) {
        break;
      }
    }

    // DM-15：零行也要写审计。
    await this.audit.write(ctx, { table: target.id, deleted });
    return deleted;
  }
}

/** 把异常压成一句人类可读的话（不泄漏堆栈与敏感信息）。 */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

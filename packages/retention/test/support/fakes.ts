/**
 * 保留期清理切片的**测试替身**。
 *
 * ## 纪律
 *
 * ① 假实现**必须实现真实端口**（`RetentionCleanupRepository` 等），
 *    端口一改，测试就编译不过——接口漂移会被立刻发现；
 * ② 假实现**不做业务判断**：它只回放预置答案。
 *    业务判断属于领域层 / 用例层，由它们自己的测试负责；
 * ③ 每次调用都被**记录**，于是"哪张表被清过""审计写了什么"可以直接断言。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { RetentionAuditEntry } from "../../src/domain/retention-audit";
import type { CleanupTarget } from "../../src/domain/cleanup-target";
import type { RetentionPolicy } from "../../src/domain/retention-policy";
import type { RetentionAuditWriter as AuditPort } from "../../src/application/retention-audit.port";
import type { RetentionCleanupRepository } from "../../src/application/retention-cleanup.port";
import type { RetentionSettingsRepository } from "../../src/application/retention-settings.port";

/** 固定的保留期策略（与 DDL 种子一致）。 */
export const SAMPLE_POLICY: RetentionPolicy = {
  call_records_days: 30,
  audit_events_days: 365,
  tasks_days: 7,
  events_days: 30,
  logs_days: 14,
  traces_days: 14,
};

/** 固定的租户 id（测试里必须稳定）。 */
export const FIXTURE_TENANTS = ["tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8"] as const;

/** 假保留期设置仓储。 */
export class FakeRetentionSettingsRepository implements RetentionSettingsRepository {
  /** 读取时被调用的次数。 */
  reads = 0;

  constructor(private readonly policy: RetentionPolicy | Error = SAMPLE_POLICY) {}

  async loadPolicy(_ctx: RequestContext): Promise<RetentionPolicy> {
    this.reads += 1;
    if (this.policy instanceof Error) {
      throw this.policy;
    }
    return this.policy;
  }
}

/** 假租户目录（复用 `packages/health` 的端口形状）。 */
export class FakeTenantDirectory {
  /** 枚举时被调用的次数。 */
  reads = 0;

  constructor(private readonly tenantIds: readonly string[] = FIXTURE_TENANTS) {}

  async listTenantIds(_ctx: RequestContext): Promise<readonly string[]> {
    this.reads += 1;
    return this.tenantIds;
  }
}

/** 一次清理调用的记录。 */
export interface CleanupCall {
  readonly tenant_id: string;
  readonly table: string;
  readonly cutoff: Date | undefined;
  readonly batchSize: number;
}

/** 假清理仓储：按 (租户, 表) 预置每批返回的行数。 */
export class FakeRetentionCleanupRepository implements RetentionCleanupRepository {
  /** 全部调用记录。 */
  readonly calls: CleanupCall[] = [];

  constructor(
    private readonly batches: Readonly<Record<string, readonly number[]>> = {},
    private readonly failures: Readonly<Record<string, Error>> = {},
  ) {}

  async deleteBatch(
    ctx: RequestContext,
    target: CleanupTarget,
    cutoff: Date | undefined,
    batchSize: number,
  ): Promise<number> {
    this.calls.push({
      tenant_id: ctx.tenant_id,
      table: target.id,
      cutoff,
      batchSize,
    });

    const failure = this.failures[`${ctx.tenant_id}:${target.id}`];
    if (failure !== undefined) {
      throw failure;
    }

    const queue = this.batches[`${ctx.tenant_id}:${target.id}`] ?? this.batches[target.id] ?? [0];
    const index =
      this.calls.filter((call) => call.tenant_id === ctx.tenant_id && call.table === target.id)
        .length - 1;
    return queue[Math.min(index, queue.length - 1)] ?? 0;
  }
}

/** 假审计写入器：记录全部审计条目。 */
export class FakeRetentionAuditWriter implements AuditPort {
  /** 全部审计条目（按写入顺序）。 */
  readonly entries: RetentionAuditEntry[] = [];
  /** 写审计时的租户（与条目一一对应）。 */
  readonly tenants: string[] = [];

  async write(ctx: RequestContext, entry: RetentionAuditEntry): Promise<void> {
    this.entries.push(entry);
    this.tenants.push(ctx.tenant_id);
  }
}

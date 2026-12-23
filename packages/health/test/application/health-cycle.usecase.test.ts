/**
 * 健康裁决**一轮**的编排用例测试（worker 的 10 秒周期）。
 *
 * 覆盖的契约：
 *   - `docs/contracts/health-heartbeat.md` §3（Health Evaluator，10s 周期）、
 *     §8.1 / §8.2（观测态映射与多实例聚合）、§8.3（派生态缓存列）；
 *   - `docs/domain/state-machines.md` §5（派生态合成表）；
 *   - `docs/conflict-ledger.md` 的 **C-08**（单一裁决器）、
 *     **C-64**（RLS 静默过滤）、**C-91**（合成表真源在状态机 §5）；
 *   - `docs/domain/tenancy-isolation.md`（worker 跨租户枚举：`tenants` 表不在 RLS 列表内）。
 *
 * 用例编号：TC-HEALTH-CYCLE-1 ~ TC-HEALTH-CYCLE-4。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  HealthCycleSummary,
  HealthEvaluatorPort,
  RuntimeStatusRefresherPort,
  RunHealthCycleUseCase,
} from "../../src/application/health-cycle.usecase";
import type { TenantDirectoryRepository } from "../../src/application/tenant-directory.repository";
import { RunHealthCycleUseCase as CycleUseCase } from "../../src/application/health-cycle.usecase";

const NOW = new Date("2026-12-16T10:00:00.000Z");

/** 租户目录的假实现。 */
class StubTenantDirectory implements TenantDirectoryRepository {
  readonly contexts: RequestContext[] = [];

  constructor(
    private readonly tenantIds: readonly string[] = [],
    private readonly error: Error | null = null,
  ) {}

  async listTenantIds(ctx: RequestContext): Promise<readonly string[]> {
    this.contexts.push(ctx);
    if (this.error !== null) {
      throw this.error;
    }
    return this.tenantIds;
  }
}

/** 裁决器的假实现。 */
class StubEvaluator implements HealthEvaluatorPort {
  readonly contexts: RequestContext[] = [];
  /** 按租户 id 抛错的租户。 */
  failingTenant: string | null = null;

  async evaluateAll(
    ctx: RequestContext,
    now?: Date,
  ): Promise<{ evaluated: number; changed: number }> {
    void now;
    this.contexts.push(ctx);
    if (this.failingTenant !== null && ctx.tenant_id === this.failingTenant) {
      throw new Error("裁决失败");
    }
    return { evaluated: 3, changed: 1 };
  }
}

/** 派生态刷新器的假实现。 */
class StubRefresher implements RuntimeStatusRefresherPort {
  readonly contexts: RequestContext[] = [];

  async refresh(ctx: RequestContext): Promise<{ deployments: number; changed: number }> {
    this.contexts.push(ctx);
    return { deployments: 2, changed: 1 };
  }
}

describe("健康裁决一轮的编排用例", () => {
  let tenants: StubTenantDirectory;
  let evaluator: StubEvaluator;
  let refresher: StubRefresher;
  let useCase: RunHealthCycleUseCase;

  beforeEach(() => {
    tenants = new StubTenantDirectory(["tnt_A", "tnt_B"]);
    evaluator = new StubEvaluator();
    refresher = new StubRefresher();
    useCase = new CycleUseCase(tenants, evaluator, refresher);
  });

  describe("TC-HEALTH-CYCLE-1 跨租户逐个裁决", () => {
    it("每个租户都裁决 + 刷新派生态", async () => {
      const summary = await useCase.run(NOW);

      expect(evaluator.contexts.map((ctx) => ctx.tenant_id)).toEqual(["tnt_A", "tnt_B"]);
      expect(refresher.contexts.map((ctx) => ctx.tenant_id)).toEqual(["tnt_A", "tnt_B"]);
      expect(summary).toMatchObject({
        tenants: 2,
        evaluated: 6,
        changed: 2,
        deployments: 4,
        runtime_changed: 2,
        failures: [],
      });
    });

    it("租户上下文是 internal 主体、project_id 为空串", async () => {
      await useCase.run(NOW);

      const ctx = evaluator.contexts[0];
      expect(ctx?.principal_type).toBe("internal");
      expect(ctx?.project_id).toBe("");
      expect(ctx?.subject).toBe("worker-health");
    });

    it("枚举租户时用的是**跨租户**上下文（tenant_id 为空串）", async () => {
      await useCase.run(NOW);

      const ctx = tenants.contexts[0];
      expect(ctx?.principal_type).toBe("internal");
      expect(ctx?.tenant_id).toBe("");
    });
  });

  describe("TC-HEALTH-CYCLE-2 单租户失败不影响其他租户", () => {
    it("一个租户抛错 → 记入 failures，其余租户照常裁决", async () => {
      evaluator.failingTenant = "tnt_A";

      const summary = await useCase.run(NOW);

      expect(summary.failures).toHaveLength(1);
      expect(summary.failures[0]?.tenant_id).toBe("tnt_A");
      expect(evaluator.contexts.map((ctx) => ctx.tenant_id)).toEqual(["tnt_A", "tnt_B"]);
      expect(summary.evaluated).toBe(3);
    });
  });

  describe("TC-HEALTH-CYCLE-3 枚举失败", () => {
    it("枚举租户抛错 → 整轮失败（向上抛，不吞异常）", async () => {
      const failing = new StubTenantDirectory([], new Error("数据库不可用"));
      const cycle = new CycleUseCase(failing, evaluator, refresher);

      await expect(cycle.run(NOW)).rejects.toThrow("数据库不可用");
      expect(evaluator.contexts).toHaveLength(0);
    });
  });

  describe("TC-HEALTH-CYCLE-4 没有租户", () => {
    it("空列表 → 什么都不做", async () => {
      const empty = new StubTenantDirectory([]);
      const cycle = new CycleUseCase(empty, evaluator, refresher);

      const summary: HealthCycleSummary = await cycle.run(NOW);

      expect(summary).toMatchObject({ tenants: 0, evaluated: 0, changed: 0, failures: [] });
      expect(evaluator.contexts).toHaveLength(0);
    });
  });
});

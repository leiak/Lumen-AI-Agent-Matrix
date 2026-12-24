/**
 * 一轮告警评估的**编排**测试：跨租户枚举 + 单租户失败隔离。
 *
 * 契约依据：
 *   - `docs/platform/alert-rules.md` §12（R-44 跨租户枚举、R-45 单租户失败隔离、
 *     R-46 引擎不退出）；
 *   - [ADR-0018](../../../docs/adr/0018-alert-engine-evaluation-loop-and-metric-source.md)
 *     决策 7（跨租户**只读**枚举 + 逐租户独立事务 + 单租户失败隔离）。
 *
 * ## 这里的隔离是**跨租户**的
 *
 * 单条规则失败不影响别的规则（用例层断言）；单个租户失败不影响别的租户
 * （本层断言）。这两层加起来才构成"一个租户的坏数据不会拖垮整个平台"。
 *
 * 用例编号：TC-ALERT-CYCLE-1 ~ TC-ALERT-CYCLE-9。
 */

import {
  RunAlertCycleUseCase,
  type AlertCycleSummary,
  type AlertEvaluationSummary,
  type AlertTenantDirectory,
  type AlertTenantEvaluatorPort,
  type AlertTenantScope,
} from "@agentvisor/alert/application";

const TENANT_A = "tn_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const TENANT_B = "tn_02ARZ3NDEKTSV4RRFFQ69G5FAV";
const TENANT_C = "tn_03ARZ3NDEKTSV4RRFFQ69G5FAV";

/** 空汇总（一个规则都没评估）。 */
const EMPTY: AlertEvaluationSummary = {
  rules: 0,
  evaluated: 0,
  changed: 0,
  skipped: 0,
  notified: 0,
  failures: [],
};

/** 假租户目录。 */
class FakeDirectory implements AlertTenantDirectory {
  tenantIds: string[] = [TENANT_A, TENANT_B];
  error: Error | undefined;

  async listTenantIds(): Promise<readonly string[]> {
    if (this.error !== undefined) {
      throw this.error;
    }
    return this.tenantIds;
  }
}

/** 假评估器：按租户决定成功还是失败。 */
class FakeEvaluator implements AlertTenantEvaluatorPort {
  readonly seen: string[] = [];
  failingTenants = new Set<string>();
  summaries = new Map<string, AlertEvaluationSummary>();

  async evaluateTenant(ctx: AlertTenantScope, _now?: Date): Promise<AlertEvaluationSummary> {
    this.seen.push(ctx.tenant_id);
    if (this.failingTenants.has(ctx.tenant_id)) {
      throw new Error(`租户 ${ctx.tenant_id} 评估失败`);
    }
    return this.summaries.get(ctx.tenant_id) ?? EMPTY;
  }
}

describe("跨租户枚举（R-44）", () => {
  it("TC-ALERT-CYCLE-1：枚举到的每个租户都被评估一次", async () => {
    const directory = new FakeDirectory();
    const evaluator = new FakeEvaluator();
    const summary = await new RunAlertCycleUseCase(directory, evaluator).run();
    expect(evaluator.seen).toEqual([TENANT_A, TENANT_B]);
    expect(summary.tenants).toBe(2);
  });

  it("TC-ALERT-CYCLE-2：枚举失败 → 异常**向上抛**（整轮做不了）", async () => {
    const directory = new FakeDirectory();
    directory.error = new Error("数据库不可用");
    const evaluator = new FakeEvaluator();
    await expect(new RunAlertCycleUseCase(directory, evaluator).run()).rejects.toThrow(
      "数据库不可用",
    );
    expect(evaluator.seen).toEqual([]);
  });

  it("TC-ALERT-CYCLE-3：没有租户 → 汇总全零，不算失败", async () => {
    const directory = new FakeDirectory();
    directory.tenantIds = [];
    const summary = await new RunAlertCycleUseCase(directory, new FakeEvaluator()).run();
    expect(summary).toEqual({
      tenants: 0,
      rules: 0,
      changed: 0,
      skipped: 0,
      notified: 0,
      failures: [],
    });
  });
});

describe("单租户失败**隔离**（R-45）", () => {
  it("TC-ALERT-CYCLE-4：一个租户失败，其它租户照常评估", async () => {
    const directory = new FakeDirectory();
    const evaluator = new FakeEvaluator();
    evaluator.failingTenants.add(TENANT_A);
    const summary = await new RunAlertCycleUseCase(directory, evaluator).run();
    expect(evaluator.seen).toEqual([TENANT_A, TENANT_B]);
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0]?.scope).toBe(TENANT_A);
  });

  it("TC-ALERT-CYCLE-5：失败的租户**不影响**其它租户的统计", async () => {
    const directory = new FakeDirectory();
    const evaluator = new FakeEvaluator();
    evaluator.failingTenants.add(TENANT_A);
    evaluator.summaries.set(TENANT_B, {
      rules: 3,
      evaluated: 3,
      changed: 2,
      skipped: 1,
      notified: 2,
      failures: [],
    });
    const summary = await new RunAlertCycleUseCase(directory, evaluator).run();
    expect(summary.rules).toBe(3);
    expect(summary.changed).toBe(2);
    expect(summary.skipped).toBe(1);
    expect(summary.notified).toBe(2);
  });

  it("TC-ALERT-CYCLE-6：所有租户都失败 → 汇总仍**正常返回**（引擎不退出）", async () => {
    const directory = new FakeDirectory();
    const evaluator = new FakeEvaluator();
    evaluator.failingTenants.add(TENANT_A);
    evaluator.failingTenants.add(TENANT_B);
    const summary = await new RunAlertCycleUseCase(directory, evaluator).run();
    expect(summary.failures).toHaveLength(2);
    expect(summary.tenants).toBe(2);
  });

  it("TC-ALERT-CYCLE-7：规则级失败的 `scope` 是 `租户/规则`", async () => {
    const directory = new FakeDirectory();
    directory.tenantIds = [TENANT_A];
    const evaluator = new FakeEvaluator();
    evaluator.summaries.set(TENANT_A, {
      rules: 2,
      evaluated: 1,
      changed: 0,
      skipped: 0,
      notified: 0,
      failures: [{ rule_id: "alr_01ARZ3NDEKTSV4RRFFQ69G5FAV", message: "指标查询失败" }],
    });
    const summary = await new RunAlertCycleUseCase(directory, evaluator).run();
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0]?.scope).toBe(`${TENANT_A}/alr_01ARZ3NDEKTSV4RRFFQ69G5FAV`);
    expect(summary.failures[0]?.message).toBe("指标查询失败");
  });

  it("TC-ALERT-CYCLE-8：租户级失败与规则级失败**分得清**", async () => {
    const directory = new FakeDirectory();
    directory.tenantIds = [TENANT_A, TENANT_B];
    const evaluator = new FakeEvaluator();
    evaluator.failingTenants.add(TENANT_A);
    evaluator.summaries.set(TENANT_B, {
      rules: 1,
      evaluated: 0,
      changed: 0,
      skipped: 0,
      notified: 0,
      failures: [{ rule_id: "alr_x", message: "落库失败" }],
    });
    const summary = await new RunAlertCycleUseCase(directory, evaluator).run();
    expect(summary.failures.map((item) => item.scope)).toEqual([TENANT_A, `${TENANT_B}/alr_x`]);
  });

  it("TC-ALERT-CYCLE-9：评估时刻被**注入**并传给每个租户", async () => {
    const directory = new FakeDirectory();
    directory.tenantIds = [TENANT_A, TENANT_B, TENANT_C];
    const evaluator = new FakeEvaluator();
    const fixed = new Date("2026-12-20T08:00:00.000Z");
    const seen: Date[] = [];
    evaluator.evaluateTenant = async (_ctx, now): Promise<AlertEvaluationSummary> => {
      seen.push(now ?? new Date());
      return EMPTY;
    };
    await new RunAlertCycleUseCase(directory, evaluator).run(fixed);
    expect(seen).toHaveLength(3);
    for (const moment of seen) {
      expect(moment.toISOString()).toBe("2026-12-20T08:00:00.000Z");
    }
  });
});

describe("汇总的形状", () => {
  it("TC-ALERT-CYCLE-10：`failures` 数组里的每一项都有 `scope` 与 `message`", async () => {
    const directory = new FakeDirectory();
    const evaluator = new FakeEvaluator();
    evaluator.failingTenants.add(TENANT_A);
    const summary: AlertCycleSummary = await new RunAlertCycleUseCase(directory, evaluator).run();
    for (const failure of summary.failures) {
      expect(typeof failure.scope).toBe("string");
      expect(failure.scope.length).toBeGreaterThan(0);
      expect(typeof failure.message).toBe("string");
      expect(failure.message.length).toBeGreaterThan(0);
    }
  });
});

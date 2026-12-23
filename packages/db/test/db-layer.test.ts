import type { Pool, PoolClient } from "pg";
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  TenantRepository,
  appendPageParams,
  isValidPageParams,
  toBooleanOrNull,
  toIsoOrUndefined,
  toIsoString,
  toNumberOrNull,
  toNumberOrUndefined,
  toPageResult,
  toStringOrUndefined,
  withCrossTenantTransaction,
} from "@agentvisor/db";

interface FakeClient {
  query: jest.Mock;
  release: jest.Mock;
}

function fakePool(): { pool: Pool; client: FakeClient; queries: string[] } {
  const queries: string[] = [];
  const client: FakeClient = {
    query: jest.fn(async (sql: string) => {
      queries.push(sql);
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
  return { pool, client, queries };
}

/** 一个只暴露 `tenantQuery` / `crossTenantQuery` 的最小仓储。 */
class TenantQueryProbe extends TenantRepository {
  constructor(pool: Pool) {
    super(pool);
  }

  run<T>(ctx: { tenant_id: string }, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.tenantQuery(ctx, fn);
  }

  runCross<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.crossTenantQuery(fn);
  }
}

describe("分页原语", () => {
  it("缺省页大小是 20、上限是 200（AI-12）", () => {
    expect(DEFAULT_PAGE_SIZE).toBe(20);
    expect(MAX_PAGE_SIZE).toBe(200);
  });

  it("占位符编号与参数数组下标严格对应", () => {
    const params: unknown[] = ["tnt_1", "prj_1"];
    const { limit, offset } = appendPageParams(params, { page: 3, pageSize: 20 });

    // 追加了两个参数 → 它们的占位符是 $3 / $4
    expect(params).toEqual(["tnt_1", "prj_1", 20, 40]);
    expect(limit).toBe("$3");
    expect(offset).toBe("$4");
  });

  it("第 1 页的 offset 是 0", () => {
    const params: unknown[] = [];
    const { offset } = appendPageParams(params, { page: 1, pageSize: 50 });
    expect(params).toEqual([50, 0]);
    expect(offset).toBe("$2");
  });

  it("分页结果按 AI-14 的包络形状给出", () => {
    const result = toPageResult([{ id: 1 }], 45, { page: 2, pageSize: 20 });

    expect(result).toEqual({
      items: [{ id: 1 }],
      page: 2,
      page_size: 20,
      total: 45,
      has_next: true,
    });
  });

  it("最后一页刚好装满时不再报「还有下一页」", () => {
    // page=2, pageSize=20, total=40 → 2*20 == 40 → 没有下一页
    const result = toPageResult(new Array(20).fill(0), 40, { page: 2, pageSize: 20 });
    expect(result.has_next).toBe(false);
  });

  it("total 为 0 时没有下一页", () => {
    const result = toPageResult([], 0, { page: 1, pageSize: 20 });
    expect(result.has_next).toBe(false);
    expect(result.total).toBe(0);
  });

  it("越界参数被识别为非法（AI-13）", () => {
    expect(isValidPageParams({ page: 1, pageSize: 20 })).toBe(true);
    expect(isValidPageParams({ page: 1, pageSize: MAX_PAGE_SIZE })).toBe(true);
    expect(isValidPageParams({ page: 0, pageSize: 20 })).toBe(false);
    expect(isValidPageParams({ page: 1.5, pageSize: 20 })).toBe(false);
    expect(isValidPageParams({ page: 1, pageSize: 0 })).toBe(false);
    expect(isValidPageParams({ page: 1, pageSize: MAX_PAGE_SIZE + 1 })).toBe(false);
  });
});

describe("行映射原语", () => {
  it("Date 归一成 ISO 字符串", () => {
    const date = new Date("2026-12-23T08:00:00.000Z");
    expect(toIsoString(date)).toBe("2026-12-23T08:00:00.000Z");
  });

  it("已经是字符串时原样返回（不重复解析）", () => {
    expect(toIsoString("2026-12-23T08:00:00.000Z")).toBe("2026-12-23T08:00:00.000Z");
  });

  it("可空时间戳：null / undefined → undefined", () => {
    expect(toIsoOrUndefined(null)).toBeUndefined();
    expect(toIsoOrUndefined(undefined)).toBeUndefined();
    expect(toIsoOrUndefined("2026-12-23T08:00:00.000Z")).toBe("2026-12-23T08:00:00.000Z");
    expect(toIsoOrUndefined(new Date("2026-12-23T08:00:00.000Z"))).toBe("2026-12-23T08:00:00.000Z");
  });

  it("NUMERIC 字符串归一成 number（pg 驱动走字符串通道）", () => {
    expect(toNumberOrNull("12.5")).toBe(12.5);
    expect(toNumberOrNull(12.5)).toBe(12.5);
  });

  it("缺失值归一成 null 而不是 0", () => {
    expect(toNumberOrNull(null)).toBeNull();
    expect(toNumberOrNull(undefined)).toBeNull();
    expect(toNumberOrUndefined(null)).toBeUndefined();
    expect(toNumberOrUndefined("3")).toBe(3);
  });

  it("可空字符串：空串是真实值，不当作缺省", () => {
    expect(toStringOrUndefined(null)).toBeUndefined();
    expect(toStringOrUndefined(undefined)).toBeUndefined();
    expect(toStringOrUndefined("")).toBe("");
  });

  it("可空布尔保留三态：null 是未知，不是 false", () => {
    expect(toBooleanOrNull(null)).toBeNull();
    expect(toBooleanOrNull(undefined)).toBeNull();
    expect(toBooleanOrNull(true)).toBe(true);
    expect(toBooleanOrNull(false)).toBe(false);
  });
});

describe("TenantRepository 基类", () => {
  it("tenantQuery 在事务内设置租户上下文并提交", async () => {
    const { pool, client, queries } = fakePool();
    const repo = new TenantQueryProbe(pool);

    const result = await repo.run({ tenant_id: "tnt_1" }, async () => "ok");

    expect(result).toBe("ok");
    expect(queries).toEqual(["BEGIN", "SELECT set_config('app.tenant_id', $1, true)", "COMMIT"]);
    expect(client.query).toHaveBeenCalledWith("SELECT set_config('app.tenant_id', $1, true)", [
      "tnt_1",
    ]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("crossTenantQuery 不设置租户上下文，但仍走事务", async () => {
    const { pool, queries } = fakePool();
    const repo = new TenantQueryProbe(pool);

    await repo.runCross(async () => undefined);

    expect(queries).toEqual(["BEGIN", "COMMIT"]);
  });

  it("跨租户事务与显式 tenantId: null 等价", async () => {
    const { pool, queries } = fakePool();
    await withCrossTenantTransaction(pool, async () => undefined);
    expect(queries).toEqual(["BEGIN", "COMMIT"]);
  });

  it("业务逻辑抛错时回滚并把错误抛给调用方", async () => {
    const { pool, queries } = fakePool();
    const repo = new TenantQueryProbe(pool);

    await expect(
      repo.run({ tenant_id: "tnt_1" }, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    expect(queries).toContain("ROLLBACK");
    expect(queries).not.toContain("COMMIT");
  });
});

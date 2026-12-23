import { Pool } from "pg";
import {
  TenantContextMissingError,
  createPool,
  createPoolFromEnv,
  withTenantTransaction,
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
  const pool = {
    connect: jest.fn(async () => client),
  } as unknown as Pool;
  return { pool, client, queries };
}

describe("createPool", () => {
  it("默认带上 application_name=agentvisor", () => {
    const pool = createPool();
    expect(pool).toBeInstanceOf(Pool);
    expect(pool.options.application_name).toBe("agentvisor");
    void pool.end();
  });

  it("applicationName 可覆盖，max / 超时可覆盖", () => {
    const pool = createPool({
      applicationName: "worker-health",
      max: 3,
      connectionTimeoutMillis: 1234,
    });
    expect(pool.options.application_name).toBe("worker-health");
    expect(pool.options.max).toBe(3);
    expect(pool.options.connectionTimeoutMillis).toBe(1234);
    void pool.end();
  });
});

describe("withTenantTransaction", () => {
  it("事务内先 BEGIN，再设置 app.tenant_id，最后 COMMIT", async () => {
    const { pool, client, queries } = fakePool();
    const result = await withTenantTransaction(pool, { tenantId: "tnt_1" }, async () => "ok");

    expect(result).toBe("ok");
    // 必须用 `set_config(..., true)` 而不是 `SET LOCAL app.tenant_id = $1`：
    // PostgreSQL 的 `SET` 是 utility 语句，不接受参数占位符，写成占位符直接语法错误。
    expect(queries).toEqual(["BEGIN", "SELECT set_config('app.tenant_id', $1, true)", "COMMIT"]);
    expect(client.query).toHaveBeenCalledWith("SELECT set_config('app.tenant_id', $1, true)", [
      "tnt_1",
    ]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("tenantId 为 null（跨租户运维）时不设置租户上下文，但仍走事务", async () => {
    const { pool, queries } = fakePool();
    await withTenantTransaction(pool, { tenantId: null }, async () => undefined);
    expect(queries).toEqual(["BEGIN", "COMMIT"]);
  });

  it("tenantId 为 undefined 时抛 TenantContextMissingError（不允许隐式跨租户）", async () => {
    const { pool } = fakePool();
    await expect(
      withTenantTransaction(
        pool,
        { tenantId: undefined as unknown as string },
        async () => undefined,
      ),
    ).rejects.toBeInstanceOf(TenantContextMissingError);
  });

  it("业务逻辑抛错时 ROLLBACK 并把错误抛给调用方", async () => {
    const { pool, client, queries } = fakePool();
    await expect(
      withTenantTransaction(pool, { tenantId: "tnt_1" }, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(queries).toContain("ROLLBACK");
    expect(queries).not.toContain("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("ROLLBACK 本身失败时不掩盖原始错误", async () => {
    const queries: string[] = [];
    const client = {
      query: jest.fn(async (sql: string) => {
        queries.push(sql);
        if (sql === "ROLLBACK") throw new Error("rollback failed");
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    const pool = { connect: jest.fn(async () => client) } as unknown as Pool;

    await expect(
      withTenantTransaction(pool, { tenantId: "tnt_1" }, async () => {
        throw new Error("original");
      }),
    ).rejects.toThrow("original");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("成功路径也必须释放连接", async () => {
    const { pool, client } = fakePool();
    await withTenantTransaction(pool, { tenantId: "tnt_1" }, async () => 1);
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});

describe("createPoolFromEnv", () => {
  const KEYS = [
    "DATABASE_URL",
    "DATABASE_HOST",
    "DATABASE_PASSWORD",
    "DATABASE_POOL_MAX",
    "DATABASE_SSL",
  ] as const;
  let backup: Record<string, string | undefined> = {};

  beforeEach(() => {
    backup = {};
    for (const key of KEYS) {
      backup[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (backup[key] === undefined) delete process.env[key];
      else process.env[key] = backup[key];
    }
  });

  it("按 DATABASE_URL 建池，并带上超时与锁等待配置", () => {
    process.env["DATABASE_URL"] = "postgresql://u:p@pg:5432/av";
    process.env["DATABASE_POOL_MAX"] = "7";
    const pool = createPoolFromEnv("agentvisor-api");
    expect(pool.options.connectionString).toBe("postgresql://u:p@pg:5432/av");
    expect(pool.options.max).toBe(7);
    expect(pool.options.application_name).toBe("agentvisor-api");
    expect(pool.options.statement_timeout).toBe(5000);
    expect(pool.options.options).toContain("lock_timeout=10000");
    void pool.end();
  });

  it("分项变量也能拼出连接串", () => {
    process.env["DATABASE_HOST"] = "pg2";
    process.env["DATABASE_PASSWORD"] = "pw";
    const pool = createPoolFromEnv();
    expect(pool.options.connectionString).toContain(
      "postgresql://visor_app:pw@pg2:5432/agentvisor",
    );
    void pool.end();
  });

  it("既没有 DATABASE_URL 也没有口令时抛错", () => {
    expect(() => createPoolFromEnv()).toThrow(/DATABASE_PASSWORD/);
  });

  it("连接串里带 sslmode 时以连接串为准（不再追加 SSL 选项）", () => {
    process.env["DATABASE_URL"] = "postgresql://u:p@pg:5432/av?sslmode=require";
    const pool = createPoolFromEnv();
    expect(pool.options.ssl).toBeUndefined();
    void pool.end();
  });

  it("DATABASE_SSL=disable 时关闭 SSL", () => {
    process.env["DATABASE_URL"] = "postgresql://u:p@pg:5432/av";
    const pool = createPoolFromEnv();
    expect(pool.options.ssl).toBe(false);
    void pool.end();
  });

  it("DATABASE_SSL=require 时不校验证书（rejectUnauthorized=false）", () => {
    process.env["DATABASE_URL"] = "postgresql://u:p@pg:5432/av";
    process.env["DATABASE_SSL"] = "require";
    const pool = createPoolFromEnv();
    expect(pool.options.ssl).toEqual({ rejectUnauthorized: false });
    void pool.end();
  });

  it("DATABASE_SSL=verify-full 时校验证书（rejectUnauthorized=true）", () => {
    process.env["DATABASE_URL"] = "postgresql://u:p@pg:5432/av";
    process.env["DATABASE_SSL"] = "verify-full";
    const pool = createPoolFromEnv();
    expect(pool.options.ssl).toEqual({ rejectUnauthorized: true });
    void pool.end();
  });
});

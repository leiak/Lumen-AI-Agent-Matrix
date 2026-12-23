/**
 * `@agentvisor/db` —— PostgreSQL 数据访问层。
 *
 * 关键约束（C-10 / ADR-0009）：
 *   ① 连接**不得**以超级用户身份建立（`NOSUPERUSER NOBYPASSRLS`）；
 *   ② 每次借出连接后必须设置 `app.tenant_id`（事务内局部作用域），且与事务边界**同生命周期**；
 *   ③ RLS 对不可见行是**静默过滤**（C-64）——影响 0 行**不等于**越权，
 *      越权判定必须靠归属查询，不能靠行数。
 */

import { Pool, type PoolClient, type PoolConfig } from "pg";
import { loadConfig, resolveDatabaseConnection } from "@agentvisor/config";

export type TenantId = string;

export interface TransactionOptions {
  /** 租户上下文；为 undefined 时表示跨租户运维操作，必须显式传 `null`。 */
  readonly tenantId: TenantId | null;
  readonly isolation?: "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE";
}

/** 租户上下文缺失时的错误类型。 */
export class TenantContextMissingError extends Error {
  constructor() {
    super("缺少租户上下文：所有仓储操作都必须在 RequestContext 内执行（C-10）");
    this.name = "TenantContextMissingError";
  }
}

/** 连接池配置。 */
export interface DbOptions extends PoolConfig {
  readonly applicationName?: string;
}

/** 创建连接池。生产必须使用 `NOSUPERUSER NOBYPASSRLS` 角色。 */
export function createPool(options: DbOptions = {}): Pool {
  const { applicationName, ...poolConfig } = options;
  return new Pool({
    application_name: applicationName ?? "agentvisor",
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...poolConfig,
  });
}

/**
 * 按环境变量创建连接池（推荐入口）。
 *
 * 变量名与优先级由 `docs/operations/config-env.md` §2 决定：
 * `DATABASE_URL` 优先于分项变量；连接池大小、超时取自 `DATABASE_POOL_*` /
 * `DATABASE_STATEMENT_TIMEOUT_MS` / `DATABASE_LOCK_TIMEOUT_MS`。
 *
 * 环境变量**只在 `@agentvisor/config` 里读**（ES-51），本包不直读 `process.env`。
 */
export function createPoolFromEnv(applicationName?: string): Pool {
  const config = loadConfig();
  if (!config.ok) {
    throw new Error(`数据库配置校验失败：\n${config.issues.join("\n")}`);
  }
  const { url, ssl } = resolveDatabaseConnection(config.env);
  return createPool({
    connectionString: url,
    applicationName: applicationName ?? "agentvisor",
    max: config.env.DATABASE_POOL_MAX,
    // 连接串里已带 sslmode 时以连接串为准；否则按 DATABASE_SSL 追加。
    ssl: url.includes("sslmode=")
      ? undefined
      : ssl === "disable"
        ? false
        : { rejectUnauthorized: ssl !== "require" },
    statement_timeout: config.env.DATABASE_STATEMENT_TIMEOUT_MS,
    options: `-c lock_timeout=${config.env.DATABASE_LOCK_TIMEOUT_MS}`,
  });
}

/**
 * 在事务中执行一段逻辑，并在事务内设置租户上下文。
 *
 * 租户变量的作用域**只覆盖当前事务**——事务结束自动失效，
 * 因此连接归还连接池时不会残留上一个租户的上下文。
 */
export async function withTenantTransaction<T>(
  pool: Pool,
  options: TransactionOptions,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (options.tenantId === undefined) {
    throw new TenantContextMissingError();
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (options.tenantId !== null) {
      // 必须用 `set_config` 而不是 `SET LOCAL app.tenant_id = $1`：
      // PostgreSQL 的 `SET` 是 utility 语句，**不接受参数占位符**，
      // 写成 `SET LOCAL ... = $1` 会直接报语法错误。
      // `set_config(name, value, is_local=true)` 是等价的"事务内设置"语义。
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [options.tenantId]);
    }
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

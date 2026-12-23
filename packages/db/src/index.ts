/**
 * `@agentvisor/db` —— PostgreSQL 数据访问层。
 *
 * 关键约束（C-10 / ADR-0009）：
 *   ① 连接**不得**以超级用户身份建立（`NOSUPERUSER NOBYPASSRLS`）；
 *   ② 每次借出连接后必须设置 `app.tenant_id`（事务内局部作用域），且与事务边界**同生命周期**；
 *   ③ RLS 对不可见行是**静默过滤**（C-64）——影响 0 行**不等于**越权，
 *      越权判定必须靠归属查询，不能靠行数。
 *
 * ## 本包的组织方式
 *
 * | 文件              | 内容                                                          |
 * | ----------------- | ------------------------------------------------------------- |
 * | `scope.ts`        | 租户作用域的**三态**类型（具体租户 / 明确跨租户 / 未提供）    |
 * | `transaction.ts`  | 事务边界与 `SET LOCAL app.tenant_id` 原语                     |
 * | `repository.ts`   | `TenantRepository` 基类（把①②③绑成一个原语）                |
 * | `pagination.ts`   | 分页参数与 `LIMIT`/`OFFSET` 占位符拼装（AI-12 ~ AI-16）       |
 * | `row-mapping.ts`  | 行值归一（`TIMESTAMPTZ` → ISO、`NUMERIC` → `number`）          |
 * | `index.ts`        | 对外出口（连接池 + 上述全部）                                  |
 *
 * 这些原语**每一个都是被复制过的**：连接池之外的租户事务、分页占位符、
 * 时间戳归一，在仓储之间各写了一遍，每一遍都是一个可以写错的地方。
 * 收进本包之后，**每一处只有一种写法**。
 */

import { Pool, type PoolConfig } from "pg";
import { loadConfig, resolveDatabaseConnection } from "@agentvisor/config";

// ---------------------------------------------------------------- 作用域

export type { TenantId, TenantScope, TenantScoped } from "./scope";

// ---------------------------------------------------------------- 事务

export {
  TenantContextMissingError,
  withCrossTenantTransaction,
  withTenantTransaction,
} from "./transaction";
export type { TransactionOptions } from "./transaction";

// ---------------------------------------------------------------- 仓储基类

export { TenantRepository } from "./repository";

// ---------------------------------------------------------------- 分页

export {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  appendPageParams,
  isValidPageParams,
  toPageResult,
} from "./pagination";
export type { PageParams, PageResult } from "./pagination";

// ---------------------------------------------------------------- 行映射

export {
  toBooleanOrNull,
  toIsoOrUndefined,
  toIsoString,
  toNumberOrNull,
  toNumberOrUndefined,
  toStringOrUndefined,
} from "./row-mapping";
export type { NumericLike, TimestampLike } from "./row-mapping";

// ---------------------------------------------------------------- 连接池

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

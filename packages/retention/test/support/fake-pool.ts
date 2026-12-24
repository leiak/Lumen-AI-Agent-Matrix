/**
 * 保留期清理切片的**假连接池**。
 *
 * ## 为什么不用真库
 *
 * 这些测试要断言的是"发了什么 SQL、带了什么参数"——那是对**语句**的断言，
 * 不是对数据的断言。真库反而会让它们变慢、变脆（还要起容器）。
 *
 * 假池仍然按 `packages/db` 的真实事务协议工作：`BEGIN` → `set_config` →
 * 业务 SQL → `COMMIT` / `ROLLBACK` → `release()`。所以
 * "每条 SQL 都带 `tenant_id`""事务内设置了租户上下文"这类断言是**真的**。
 */

import type { Pool } from "pg";

/** 一次被记录下来的查询。 */
export interface RecordedQuery {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** 假连接池。 */
export interface FakePool {
  readonly pool: Pool;
  /** 按发出顺序记录的全部查询（含 `BEGIN` / `COMMIT`）。 */
  readonly queries: RecordedQuery[];
  /** 只记录业务 SQL（滤掉事务控制语句）。 */
  businessQueries(): RecordedQuery[];
}

/** 一条"匹配到就返回这些行"的规则。 */
export interface ResponseRule {
  /** SQL 里出现这个片段就命中（按声明顺序取**第一条**命中的）。 */
  readonly match: string;
  /** 命中的行（`SELECT` 的结果集）。 */
  readonly rows?: readonly unknown[];
  /** 命中时返回的行数（`DELETE` 的 `rowCount`）。 */
  readonly rowCount?: number;
}

/**
 * 造一个假连接池。
 *
 * @param rules 响应规则；未命中的 SQL 返回**空行集**。
 */
export function createFakePool(rules: readonly ResponseRule[] = []): FakePool {
  const queries: RecordedQuery[] = [];

  const client = {
    query: jest.fn(async (sql: string, params?: readonly unknown[]) => {
      queries.push({ sql, params: params ?? [] });
      const rule = rules.find((item) => sql.includes(item.match));
      return {
        rows: rule === undefined ? [] : [...(rule.rows ?? [])],
        rowCount: rule?.rowCount ?? rule?.rows?.length ?? 0,
      };
    }),
    release: jest.fn(),
  };

  const pool = { connect: jest.fn(async () => client) } as unknown as Pool;

  return {
    pool,
    queries,
    businessQueries(): RecordedQuery[] {
      return queries.filter(
        (item) =>
          item.sql !== "BEGIN" &&
          item.sql !== "COMMIT" &&
          item.sql !== "ROLLBACK" &&
          !item.sql.includes("set_config"),
      );
    },
  };
}

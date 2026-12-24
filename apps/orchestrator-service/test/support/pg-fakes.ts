/**
 * `apps/orchestrator-service` 的**本地**假连接池与夹具。
 *
 * ## 为什么不能直接用 `apps/api` 的那一份
 *
 * ES-04 禁止 `apps/` 互相 import——`apps/api/test/support/fakes.ts` 里那套
 * 假连接池已经很好，但它住在另一个 app 里，编排服务拿不到。
 *
 * 与 api 那份的**唯一差别**是这里更薄：编排侧只做**读候选集 / 写调用记录 /
 * 回写执行态**三件事，不需要 api 那边的凭证、幂等、审计等夹具。
 * 语义（占位符自检、`businessQueries` 过滤）保持一致——两份"缺省语义"必须一致，
 * 否则"这个 app 以为 SQL 没问题"就成了一句空话。
 */

import type { Pool, PoolClient } from "pg";
import type { RequestContext } from "@agentvisor/tenancy";

/** 固定租户 / 项目 / 环境 id（测试里必须稳定）。 */
export const FIXTURE = {
  tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  environment_id: "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  version_id: "ver_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  instance_id: "inst_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  orchestration_id: "orc_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  execution_id: "exec_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  subject: "usr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
} as const;

/** 造一个请求上下文。 */
export function requestContext(overrides: Partial<RequestContext> = {}): RequestContext {
  return {
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    subject: FIXTURE.subject,
    principal_type: "user",
    roles: ["project_owner"],
    trace_id: FIXTURE.trace_id,
    request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
    ...overrides,
  };
}

/** 一次被执行的查询。 */
export interface RecordedQuery {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** 脚本条目：命中 `contains` 子串时返回 `rows`（或抛出 `error`，模拟 PG 报错）。 */
export interface SqlScriptEntry {
  readonly contains: string;
  readonly rows: readonly unknown[];
  /** 命中时抛出的错误。 */
  readonly error?: Error;
  /**
   * 命中时返回的受影响行数；缺省等于 `rows.length`（UPDATE 场景模拟"命中 / 未命中"）。
   *
   * 显式给 `null` 可以模拟"驱动返回了 `rowCount: null`"（无结果集的命令）——
   * 生产代码里的 `result.rowCount ?? 0` 就是为这种情况准备的。
   */
  readonly rowCount?: number | null;
}

/**
 * 取出一条 SQL 里用到的**全部占位符序号**（去重、升序）。
 *
 * 用于断言"占位符与参数一一对应"——两者不等时 PostgreSQL 只在**执行期**报错，
 * 单测若不自己数一遍，一路绿灯到联调才炸。
 */
export function sqlPlaceholderIndices(sql: string): number[] {
  const found = new Set<number>();
  for (const match of sql.matchAll(/\$(\d+)/g)) {
    found.add(Number.parseInt(match[1] ?? "0", 10));
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * 核对一条 SQL 的占位符序号与参数个数是否一一对应。
 *
 * @throws Error 占位符不是 `1..n` 连续序号，或个数与参数个数不等。
 */
export function assertPlaceholderCount(sql: string, params: readonly unknown[]): void {
  const indices = sqlPlaceholderIndices(sql);
  const expected = params.map((_, index) => index + 1);
  const same =
    indices.length === expected.length &&
    indices.every((value, index) => value === expected[index]);
  if (same) {
    return;
  }
  throw new Error(
    `SQL 占位符与参数个数不一致：SQL 用到 $${indices.join(",$") || "（无）"}，` +
      `但传了 ${params.length} 个参数（应为 $1..$${params.length}）。\n${sql}`,
  );
}

/**
 * 假连接池。
 *
 * `withTenantTransaction` 只会用到 `connect()` / `query()` / `release()`，
 * 这里实现这三个并把**全部** SQL 记录下来，便于断言"带没带租户条件"。
 */
export class FakePool {
  /** 全部执行过的查询（含事务控制语句）。 */
  readonly recorded: RecordedQuery[] = [];
  /** 连接归还次数。 */
  released = 0;

  constructor(private readonly script: readonly SqlScriptEntry[] = []) {}

  async connect(): Promise<PoolClient> {
    const client = {
      query: async (
        sql: string,
        params: unknown[] = [],
      ): Promise<{ rows: unknown[]; rowCount: number | null }> => {
        assertPlaceholderCount(sql, params);
        this.recorded.push({ sql, params });
        const hit = this.script.find((entry) => sql.includes(entry.contains));
        if (hit?.error !== undefined) {
          throw hit.error;
        }
        const rows = hit === undefined ? [] : [...hit.rows];
        const rowCount =
          hit === undefined || hit.rowCount === undefined ? rows.length : hit.rowCount;
        return { rows, rowCount };
      },
      release: (): void => {
        this.released += 1;
      },
    };
    return client as unknown as PoolClient;
  }

  /** 业务 SQL（剔除 `BEGIN` / `COMMIT` / `ROLLBACK` / `set_config`）。 */
  businessQueries(): RecordedQuery[] {
    return this.recorded.filter(
      (query) =>
        !/^\s*(BEGIN|COMMIT|ROLLBACK)\s*$/i.test(query.sql) && !query.sql.includes("set_config"),
    );
  }
}

/** 取出所有 `set_config` 调用（用于断言租户上下文设置）。 */
export function setConfigCalls(pool: FakePool): { name: string; value: string }[] {
  return pool.recorded
    .filter((query) => query.sql.includes("set_config"))
    .map((query) => ({
      name: /set_config\('([^']+)'/.exec(query.sql)?.[1] ?? "",
      value: typeof query.params[0] === "string" ? query.params[0] : "",
    }));
}

/** 把假连接池当成 `Pool` 传给仓储（运行时行为完全一致，只有类型不同）。 */
export function asPool(pool: FakePool): Pool {
  return pool as unknown as Pool;
}

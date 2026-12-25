/**
 * `@agentvisor/test-utils/testing` —— **跨包共享**的测试夹具与假实现。
 *
 * ## 为什么这些东西住在**包里**而不是每个 app 各写一份
 *
 * 异步任务切片（`packages/task-runtime`）与出向调用切片（`packages/agent-runtime`）
 * 各自带 PostgreSQL 仓储，也各自要断言"这条 SQL 带没带 `tenant_id` 条件"。
 * 如果每个包各抄一份假连接池，就会出现**三份**"占位符与参数一一对应"的校验器——
 * 改了一份，另外两份就悄悄失效了（本仓库已经踩过一次同类的坑：
 * `tasks` 的 INSERT 列数与占位符数不等，单测只断言了 `toContain("INSERT INTO tasks")`，
 * 一路绿灯到联调才炸）。
 *
 * 所以：**一份实现，三处消费**。
 *
 * ## 纪律
 *
 * ① 这里的夹具**只做夹具**：固定 id、造上下文、回放 SQL。
 *    **不做业务判断**——那是领域层 / 用例层自己的测试的职责。
 * ② 假连接池**自己数一遍占位符**：序号不是 `1..n` 连续时**立刻抛错**，
 *    而不是等到真库执行期才炸（`bind message supplies N parameters…`）。
 * ③ 端口假实现**必须实现真实端口**，这样端口一改，测试就编译不过——
 *    漂移会被立刻发现，而不是被 `any` 悄悄吞掉。
 *
 * ## 依赖方向
 *
 * 本模块只依赖 `@agentvisor/tenancy`（`RequestContext`）与 `pg` 的**类型**，
 * 不依赖任何业务包（ES-14：横切底座）。
 */

import type { PoolClient } from "pg";
import type { RequestContext } from "@agentvisor/tenancy";

/** 固定租户 / 项目 / 用户 id（测试里必须稳定，不能用随机值）。 */
export const FIXTURE = {
  tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  other_tenant_id: "tnt_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  other_project_id: "prj_2K8QF3M5T7X9B1C3D5F7H9J2M4",
  agent_id: "agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  version_id: "ver_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  deployment_id: "dep_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  instance_id: "inst_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  environment_id: "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  credential_id: "cred_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  subject: "usr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
} as const;

/** 造一个请求上下文。 */
export function requestContext(overrides: Partial<RequestContext> = {}): RequestContext {
  return {
    tenant_id: FIXTURE.tenant_id,
    project_id: FIXTURE.project_id,
    subject: FIXTURE.subject,
    principal_type: "user",
    roles: ["project_owner"],
    trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
    request_id: "req_2K8QF3M5T7X9B1C3D5F7H9J2M4",
    ...overrides,
  };
}

// --------------------------------------------------------------------- 假连接池

/** 一次被执行的查询。 */
export interface RecordedQuery {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** 脚本条目：命中 `contains` 子串时返回 `rows`（或抛出 `error`，模拟 PG 报错）。 */
export interface SqlScriptEntry {
  readonly contains: string;
  readonly rows: unknown[];
  /** 命中时抛出的错误（用于模拟唯一约束冲突等）。 */
  readonly error?: Error;
  /** 命中时返回的受影响行数；缺省等于 `rows.length`（UPDATE 场景用来模拟"命中 / 未命中"）。 */
  readonly rowCount?: number;
}

/**
 * 取出一条 SQL 里用到的**全部占位符序号**（去重、升序）。
 *
 * 用于断言"占位符与参数一一对应"——两者不等时，PostgreSQL 会在**执行期**才报错：
 * `bind message supplies N parameters, but prepared statement requires M`，
 * 或者（列数与占位符数不等时）`INSERT has more expressions than target columns`。
 *
 * 这类错误**只有真库才暴露**。本仓库就踩过一次：`tasks` 的 INSERT 有 21 列 /
 * 21 个参数，却写了 22 个占位符——单测只断言了 `toContain("INSERT INTO tasks")`，
 * 于是一路绿灯到联调才炸（`apps/api/test/live/runtime.live-check.ts` 的 TC-RUNTIME-LIVE-7）。
 * 所以假连接池现在**自己数一遍**。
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
      `但传了 ${params.length} 个参数（应为 $1..$${params.length}）。
${sql}`,
  );
}

/**
 * 假连接池。
 *
 * `withTenantTransaction` 只会用到 `connect()` / `query()` / `release()`，
 * 这里实现这三个并把**全部** SQL 记录下来，便于断言"带没带租户条件"。
 *
 * ## 它同时是一个 SQL 形状校验器
 *
 * 每条 SQL 都会核对"占位符序号 === 参数下标"（`1..n` 连续）。
 * 不一致时**立刻抛错**，而不是等到真库执行期才炸——见 `sqlPlaceholderIndices`
 * 的注释：这个坑本仓库真踩过。
 */
export class FakePool {
  /** 全部执行过的查询（含事务控制语句）。 */
  readonly recorded: RecordedQuery[] = [];
  /** 连接归还次数。 */
  released = 0;

  constructor(private readonly script: readonly SqlScriptEntry[] = []) {}

  connect(): Promise<PoolClient> {
    const client = {
      query: (
        sql: string,
        params: unknown[] = [],
      ): Promise<{ rows: unknown[]; rowCount: number }> => {
        assertPlaceholderCount(sql, params);
        this.recorded.push({ sql, params });
        const hit = this.script.find((entry) => sql.includes(entry.contains));
        if (hit?.error !== undefined) {
          return Promise.reject(hit.error);
        }
        const rows = hit === undefined ? [] : hit.rows;
        return Promise.resolve({ rows, rowCount: hit?.rowCount ?? rows.length });
      },
      release: (): void => {
        this.released += 1;
      },
    };
    return Promise.resolve(client as unknown as PoolClient);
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
      // 租户 id 一定是字符串；参数类型是 `unknown`，不能直接 `String(...)`
      // （非字符串会走 Object 的默认字符串化，产出 "[object Object]"）。
      value: typeof query.params[0] === "string" ? query.params[0] : "",
    }));
}

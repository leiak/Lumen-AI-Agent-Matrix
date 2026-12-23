"use strict";
/**
 * 仓库私有 ESLint 规则的单元测试。
 *
 * 这三个规则运行在 **CommonJS** 里（ESLint 直接 require 它们），
 * 因此用 `RuleTester` 而不是类型化的 lint 流水线来保证质量。
 *
 * 覆盖的规则（工程规范 §3.1）：
 *   - local/no-missing-request-context
 *   - local/no-hardcoded-secret
 *   - local/no-select-star
 *   - local/no-direct-tenant-transaction
 *   - local/no-local-row-mapper
 *
 * 解析器：前两条规则针对 TypeScript 源码（类型注解是判断依据），
 * 因此 RuleTester 用 `@typescript-eslint/parser`；第三条只处理字符串字面量，
 * 用同一个解析器也不影响。
 */

const { RuleTester } = require("eslint");
// ESLint 8 的 RuleTester 要求 `parser` 是**模块路径字符串**（传对象会静默回退到 espree，
// 于是类型注解直接报 "Unexpected token :"）。用 require.resolve 拿到绝对路径。
const tsParserPath = require.resolve("@typescript-eslint/parser");

const noMissingRequestContext = require("../rules/no-missing-request-context");
const noHardcodedSecret = require("../rules/no-hardcoded-secret");
const noSelectStar = require("../rules/no-select-star");
const noDirectTenantTransaction = require("../rules/no-direct-tenant-transaction");
const noLocalRowMapper = require("../rules/no-local-row-mapper");

const ruleTester = new RuleTester({
  parserOptions: { ecmaVersion: 2022, sourceType: "module" },
});

// ESLint 8 的 RuleTester 不接受构造期 `parser` 选项，必须**逐用例**声明解析器。
const withTsParser = (cases) => cases.map((item) => ({ parser: tsParserPath, ...item }));

ruleTester.run("local/no-missing-request-context", noMissingRequestContext, {
  valid: withTsParser([
    {
      // 仓储文件 + 首参是 RequestContext → 放行
      filename: "/repo/packages/db/src/repositories/agent.repository.ts",
      code: "class AgentRepository { find(ctx: RequestContext) { return ctx; } }",
    },
    {
      // 非仓储文件 + 非 Repository 类名 → 规则不适用
      filename: "/repo/packages/db/src/other.ts",
      code: "class NotARepository { find(ctx: RequestContext) { return ctx; } }",
    },
    {
      filename: "/repo/packages/db/src/other.ts",
      code: "class Helper { helper() { return 1; } }",
    },
    {
      // 构造器接收的是连接池等基础设施对象，不是租户上下文 → 放行
      filename: "/repo/packages/db/src/repositories/agent.repository.ts",
      code:
        "class AgentRepository { constructor(private pool: Pool) {} " +
        "find(ctx: RequestContext) { return ctx; } }",
    },
    {
      // private 内部方法只在已建立租户上下文的事务内运行 → 放行
      filename: "/repo/packages/db/src/repositories/agent.repository.ts",
      code:
        "class AgentRepository { private insert(client: PoolClient) { return client; } " +
        "find(ctx: RequestContext) { return ctx; } }",
    },
    {
      // protected 内部方法同理 → 放行
      filename: "/repo/packages/db/src/repositories/agent.repository.ts",
      code:
        "class AgentRepository { protected insert(client: PoolClient) { return client; } " +
        "find(ctx: RequestContext) { return ctx; } }",
    },
  ]),
  invalid: withTsParser([
    {
      // 仓储方法没有参数
      filename: "/repo/packages/db/src/repositories/agent.repository.ts",
      code: "class AgentRepository { find() { return 1; } }",
      errors: [{ messageId: "missing" }],
    },
    {
      // 首参存在但**没有类型注解** —— 同样不满足「首参必须是 ctx: RequestContext」
      filename: "/repo/packages/db/src/repositories/agent.repository.ts",
      code: "class AgentRepository { find(ctx) { return ctx; } }",
      errors: [{ messageId: "missing" }],
    },
    {
      // 首参有注解但类型不对
      filename: "/repo/packages/db/src/repositories/agent.repository.ts",
      code: "class AgentRepository { find(id: string) { return id; } }",
      errors: [{ messageId: "wrongType" }],
    },
    {
      // 类名以 Repository 结尾 → 即使文件路径不在 repositories/ 下也适用
      filename: "/repo/packages/db/src/other.ts",
      code: "class AgentRepository { find(id: string) { return id; } }",
      errors: [{ messageId: "wrongType" }],
    },
    {
      // 私有方法豁免，但**公开**方法漏掉 ctx 仍要报错——豁免不能扩大到公开入口
      filename: "/repo/packages/db/src/repositories/agent.repository.ts",
      code:
        "class AgentRepository { private insert(client: PoolClient) { return client; } " +
        "find(id: string) { return id; } }",
      errors: [{ messageId: "wrongType" }],
    },
  ]),
});

ruleTester.run("local/no-hardcoded-secret", noHardcodedSecret, {
  valid: withTsParser([
    { code: "const token = process.env.TOKEN;" },
    { code: "const password = '***';" },
    { code: "const secretRef = 'secret://platform/ksk/db';" },
    { code: "const token = '${env.TOKEN}';" },
    { code: "const username = 'admin';" },
    { code: "const token = '';" },
    // ID 前缀常量（术语表 §7）是公开约定，不是密钥
    { code: "const ID_PREFIX = { credential: 'cred_', agent: 'agt_' };" },
  ]),
  invalid: withTsParser([
    { code: "const password = 'hunter2-very-secret';", errors: [{ messageId: "hardcoded" }] },
    { code: "const apiKey = 'ak-live-1234567890';", errors: [{ messageId: "hardcoded" }] },
    {
      code: "const cfg = { secret: 'plain-text-secret' };",
      errors: [{ messageId: "hardcoded" }],
    },
  ]),
});

ruleTester.run("local/no-select-star", noSelectStar, {
  valid: withTsParser([
    { code: "const sql = 'SELECT id, name FROM agents';" },
    { code: "const sql = 'select tenant_id from agents';" },
    { code: "const notSql = 'star * import';" },
    // 负向断言：`SELECT *` 在这里是**被禁止的目标**，不是被禁止的行为
    { code: "expect(sql).not.toContain('SELECT *');" },
    { code: 'expect(sql).not.toContain("select * from agents");' },
    // 测试标题：**点名**被禁止的写法是标题的正常职责，不是执行了它
    { code: "it('UPDATE 带 tenant_id 条件，且不带 SELECT *（ES-54）', () => {});" },
    { code: "describe('SELECT * 纪律', () => {});" },
    { code: "it.each([1])('用例 SELECT *', () => {});" },
  ]),
  invalid: withTsParser([
    { code: "const sql = 'SELECT * FROM agents';", errors: [{ messageId: "selectStar" }] },
    { code: "const sql = 'select * from agents';", errors: [{ messageId: "selectStar" }] },
    { code: "const sql = 'SELECT DISTINCT * FROM agents';", errors: [{ messageId: "selectStar" }] },
    { code: "const sql = 'select  *  from agents';", errors: [{ messageId: "selectStar" }] },
    // 正向断言同样要报错：断言"含有 SELECT *" 是在为坏 SQL 背书
    { code: "expect(sql).toContain('SELECT *');", errors: [{ messageId: "selectStar" }] },
    // 真的拿去查询 → 报错
    { code: "pool.query('SELECT * FROM agents');", errors: [{ messageId: "selectStar" }] },
  ]),
});

ruleTester.run("local/no-direct-tenant-transaction", noDirectTenantTransaction, {
  valid: withTsParser([
    {
      // 仓储里走基类 → 放行
      filename: "/repo/apps/api/src/infrastructure/alerting/postgres-alert.repository.ts",
      code:
        "class PostgresAlertRepository extends TenantRepository {" +
        "  find(ctx) { return this.tenantQuery(ctx, async (c) => c.query('SELECT 1')); } }",
    },
    {
      // 非仓储文件 + 非仓储类 → 规则不适用
      filename: "/repo/apps/api/src/interface/http/query.ts",
      code: "class Helper { run() { return withTenantTransaction(pool, { tenantId: 't' }, fn); } }",
    },
    {
      // 定义处（packages/db）不受约束：基类内部当然要直接调
      filename: "/repo/packages/db/src/repository.ts",
      code:
        "class TenantRepository {" +
        "  q(ctx, fn) { return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn); } }",
    },
    {
      // 类名以 Repository 结尾，但文件不在仓储目录 → 规则按类名生效，走基类就放行
      filename: "/repo/apps/api/src/other/thing.ts",
      code: "class ThingRepository { run() { return this.tenantQuery(ctx, fn); } }",
    },
    {
      // 事务体里用基类给的 client 查询 → 放行（client 不是连接池）
      filename: "/repo/apps/api/src/infrastructure/alerting/postgres-alert.repository.ts",
      code:
        "class PostgresAlertRepository extends TenantRepository { run(ctx) { " +
        "return this.tenantQuery(ctx, async (client) => client.query('SELECT 1')); } }",
    },
  ]),
  invalid: withTsParser([
    {
      // 仓储文件里直调租户事务
      filename: "/repo/apps/api/src/infrastructure/alerting/postgres-alert.repository.ts",
      code:
        "class PostgresAlertRepository { run() { " +
        "return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn); } }",
      errors: [{ messageId: "directCall" }],
    },
    {
      // 继承基类的仓储（类名不以 Repository 结尾）里直调跨租户事务
      filename: "/repo/apps/api/src/infrastructure/identity/postgres-inbound-credential.store.ts",
      code:
        "class PostgresInboundCredentialStore extends TenantRepository { run() { " +
        "return withCrossTenantTransaction(this.pool, { tenantId: null }, fn); } }",
      errors: [{ messageId: "directCall" }],
    },
    {
      // 类名以 Repository 结尾即生效（哪怕文件路径不像仓储）
      filename: "/repo/apps/api/src/other/thing.ts",
      code:
        "class ThingRepository { run() { " +
        "return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn); } }",
      errors: [{ messageId: "directCall" }],
    },
    {
      // **模块级**的直调也算数——仓储文件里的顶层辅助函数同样不许绕过基类
      filename: "/repo/apps/api/src/infrastructure/credentials/postgres-credential-directory.ts",
      code:
        "function loadAll(pool, ctx) { " +
        "return withTenantTransaction(pool, { tenantId: ctx.tenant_id }, fn); }",
      errors: [{ messageId: "directCall" }],
    },
    {
      // 绕过基类的另一半：直接 pool.query()——没有事务，就没有租户上下文
      filename: "/repo/apps/api/src/infrastructure/alerting/postgres-alert.repository.ts",
      code: "class PostgresAlertRepository { run() { return this.pool.query('SELECT 1'); } }",
      errors: [{ messageId: "bypass" }],
    },
    {
      // 直接 pool.connect() 同理
      filename: "/repo/apps/api/src/infrastructure/credentials/postgres-credential-directory.ts",
      code: "class PostgresCredentialDirectory { run() { return pool.connect(); } }",
      errors: [{ messageId: "bypass" }],
    },
  ]),
});

ruleTester.run("local/no-local-row-mapper", noLocalRowMapper, {
  valid: withTsParser([
    {
      // 仓储里直接用共享的行映射 → 放行
      filename: "/repo/apps/api/src/infrastructure/alerting/postgres-alert.repository.ts",
      code:
        "class PostgresAlertRepository { map(row) { " +
        "return { created_at: toIsoString(row.created_at) }; } }",
    },
    {
      // 非仓储文件 → 规则不适用（Loki 的 toIsoTimestamp 之类的地方不受影响）
      filename: "/repo/apps/api/src/infrastructure/observability/loki-log-query.ts",
      code: "function toIsoTimestamp(raw) { return raw; }",
    },
    {
      // 仓储里定义**别的**本地函数不受影响
      filename: "/repo/apps/api/src/infrastructure/catalog/postgres-agent-catalog.repository.ts",
      code: "class Repo { map(v) { return v === null ? undefined : v.slice(0, 10); } }",
    },
    {
      // 定义处（packages/db）不受约束
      filename: "/repo/packages/db/src/row-mapping.ts",
      code: "export function toIsoString(value) { return value.toISOString(); }",
    },
  ]),
  invalid: withTsParser([
    {
      filename: "/repo/apps/api/src/infrastructure/alerting/postgres-alert.repository.ts",
      code: "function toIso(value) { return value.toISOString(); }",
      errors: [{ messageId: "localMapper" }],
    },
    {
      // 可空变体同样禁止（两份副本迟早漂移）
      filename: "/repo/apps/api/src/infrastructure/credentials/postgres-credential-directory.ts",
      code: "function toIso(value) { return value === null ? undefined : value.toISOString(); }",
      errors: [{ messageId: "localMapper" }],
    },
    {
      // 箭头函数形态
      filename: "/repo/apps/api/src/infrastructure/alerting/postgres-alert.repository.ts",
      code: "const toIso = (value) => value.toISOString();",
      errors: [{ messageId: "localMapper" }],
    },
    {
      // 继承基类的仓储（类名不以 Repository 结尾）里自己写一份
      filename: "/repo/apps/api/src/infrastructure/audit/postgres-audit-sink.ts",
      code:
        "class PostgresAuditSink extends TenantRepository { " +
        "toIso(value) { return value.toISOString(); } }",
      errors: [{ messageId: "localMapper" }],
    },
  ]),
});

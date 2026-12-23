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

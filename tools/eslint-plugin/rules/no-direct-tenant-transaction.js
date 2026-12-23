"use strict";
/**
 * local/no-direct-tenant-transaction
 *
 * 规则：仓储里**禁止**直接调用 `withTenantTransaction` / `withCrossTenantTransaction`，
 * 只能通过 `TenantRepository` 基类的 `this.tenantQuery(ctx, …)` /
 * `this.crossTenantQuery(…)`。
 *
 * 依据：docs/engineering/engineering-standards.md §2.4 的 **ES-89 / ES-90**；
 *       docs/domain/tenancy-isolation.md（C-10）；
 *       [ADR-0013](docs/adr/0013-orm-and-migration-tooling.md) 决策 5
 *       （「在数据访问层封装唯一的事务入口 … 同时加 lint 规则拦截绕过该入口的调用」）；
 *       [ADR-0009](docs/adr/0009-multi-tenant-rls-isolation.md) §三
 *       （`SET LOCAL` 只在事务内生效）。
 *
 * ## 为什么这条规则值得存在
 *
 * `withTenantTransaction` 本身是对的——它把 `BEGIN` / `set_config` / `COMMIT`
 * 绑成了一个不可分割的原语。问题出在**它是可以被随手调用的**：
 * 任何一个仓储都可以写 `withTenantTransaction(this.pool, { tenantId: … }, fn)`，
 * 于是"事务 + 租户上下文"这件事又散回到每个仓储手里。
 *
 * 而散开之后，"跨租户"这个决定也会散开：
 * `withTenantTransaction(this.pool, { tenantId: null }, …)` 和
 * `this.crossTenantQuery(…)` 在**实现上完全等价**，在**读起来**上却完全不同——
 * 前者看不出这是不是一次有意为之的跨租户操作。
 *
 * 基类把它们分成两个**名字**，跨租户从此是一个"看得见"的决定（ES-90）。
 *
 * ## 顺带堵住另一半：**直接使用连接池**
 *
 * 直调 `withTenantTransaction` 只是一半的绕过路径——另一半更隐蔽：
 * 直接 `pool.connect()` / `pool.query()`。
 * 那样做的话 `BEGIN` / `set_config` / `COMMIT` **一个都没有**，
 * 租户上下文自然也不存在——查询会**静默地**返回空结果
 * （RLS 是 fail-closed 的，方向是安全的，但功能是坏的）。
 * ADR-0013 决策 5 要求"加 lint 规则拦截绕过该入口的调用"，
 * 这一条就是那个 lint 规则里的另一半。
 *
 * ## 生效范围
 *
 * 见 `rules/_scope.js`：路径命中仓储命名、类名以 `Repository` 结尾、
 * 或继承 `TenantRepository`——三者任一命中即生效。
 *
 * `packages/db` 自身**不在**生效范围内——它是原语的**定义处**，
 * 不是使用者。
 */

const {
  enclosingClass,
  isDefinitionSite,
  isRepositoryClass,
  isRepositoryPath,
} = require("./_scope");

/** 被禁止的直调函数 → 应改用的基类方法。 */
const FORBIDDEN = {
  withTenantTransaction: "this.tenantQuery(ctx, …)",
  withCrossTenantTransaction: "this.crossTenantQuery(…)",
};

/**
 * 连接池上被禁止直接调用的方法。
 *
 * 只认**名字像池子**的对象（`pool` / `this.pool` / `appPool` …）——
 * 回调里拿到的 `client`（`PoolClient`）当然要照常 `query`，
 * 那是基类交给事务体的东西。
 */
const FORBIDDEN_POOL_METHODS = ["connect", "query"];

/** 对象的"像不像连接池"：名字以 `pool` 结尾（忽略大小写）。 */
function looksLikePool(node) {
  if (!node) return false;
  if (node.type === "Identifier") return /pool$/i.test(node.name);
  if (node.type === "MemberExpression" && !node.computed) {
    const property = node.property;
    if (property.type === "Identifier") return /pool$/i.test(property.name);
    if (property.type === "Literal" && typeof property.value === "string") {
      return /pool$/i.test(property.value);
    }
  }
  return false;
}

module.exports = {
  meta: {
    type: "problem",
    docs: {
      description: "仓储里禁止直接调用 withTenantTransaction，必须走 TenantRepository 基类",
      recommended: true,
    },
    schema: [],
    messages: {
      directCall:
        "仓储里禁止直接调用 `{{fn}}`（ES-89 / ES-90）：请改用 `{{replacement}}`——" +
        "基类把「事务边界 + 租户上下文 + 归还连接」绑成一个不可分割的原语，" +
        "而 `crossTenantQuery` 让「跨租户」这个决定在代码里看得见。",
      bypass:
        "仓储里禁止绕过基类直接使用连接池（ES-89）：`{{method}}` 只能由基类在事务内调用——" +
        "绕过去就没有 `BEGIN` / `set_config('app.tenant_id', …)` / `COMMIT`，" +
        "租户上下文不存在，RLS 会**静默地**把行过滤成空集（ADR-0009 §三 / ADR-0013 决策 5）。",
    },
  },
  create(context) {
    // Windows 上 ESLint 给的是**反斜杠**路径，路径判定必须先归一化成正斜杠。
    const filename = (context.getFilename() || "").replace(/\\/g, "/");
    // 定义处不受约束。
    if (isDefinitionSite(filename)) return {};

    const fileIsRepositoryPath = isRepositoryPath(filename);

    /** 待判定的调用点：{ node, fn }。 */
    const candidates = [];
    /** 待判定的"绕过基类直接用池子"调用点：{ node, method }。 */
    const bypasses = [];
    /** 本文件里是否存在仓储类（继承 TenantRepository 或类名以 Repository 结尾）。 */
    let fileHasRepositoryClass = false;

    return {
      ClassDeclaration(node) {
        if (isRepositoryClass(node)) fileHasRepositoryClass = true;
      },
      ClassExpression(node) {
        if (isRepositoryClass(node)) fileHasRepositoryClass = true;
      },
      CallExpression(node) {
        const callee = node.callee;
        if (!callee) return;

        // ① 直调原语：withTenantTransaction / withCrossTenantTransaction
        if (callee.type === "Identifier") {
          const replacement = FORBIDDEN[callee.name];
          if (replacement) {
            candidates.push({ node, name: callee.name, replacement });
          }
          return;
        }

        // ② 绕过基类的另一半路径：pool.connect() / pool.query()
        if (callee.type !== "MemberExpression" || callee.computed) return;
        const property = callee.property;
        if (!property || property.type !== "Identifier") return;
        if (!FORBIDDEN_POOL_METHODS.includes(property.name)) return;
        if (!looksLikePool(callee.object)) return;
        bypasses.push({ node, method: property.name });
      },
      // 判定放到 Program:exit：源码里**模块级**的直调可能出现在类声明**之前**，
      // 遍历到它的时候还不知道这个文件是不是仓储文件。
      "Program:exit"() {
        const fileIsRepository = fileIsRepositoryPath || fileHasRepositoryClass;
        for (const { node, name, replacement } of candidates) {
          const cls = enclosingClass(node);
          const inRepositoryClass = cls !== null && isRepositoryClass(cls);
          if (!fileIsRepository && !inRepositoryClass) continue;
          context.report({
            node,
            messageId: "directCall",
            data: { fn: name, replacement },
          });
        }
        for (const { node, method } of bypasses) {
          context.report({ node, messageId: "bypass", data: { method } });
        }
      },
    };
  },
};

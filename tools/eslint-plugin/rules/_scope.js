"use strict";
/**
 * 「什么是仓储」的**统一判定**。
 *
 * `no-direct-tenant-transaction` 与 `no-local-row-mapper` 共用这份判定——
 * 两条规则管的是同一类文件，判定口径一旦分叉，就会出现
 * "A 规则管这个文件、B 规则不管"的缝。
 *
 * ## 三条判定（任一命中即视为仓储）
 *
 * | # | 判定                       | 依据                                                        |
 * | - | -------------------------- | ----------------------------------------------------------- |
 * | 1 | **路径**命中仓储命名        | `repositories/` 目录 / `*.repository.ts` / `postgres-*.ts`    |
 * | 2 | **类名**以 `Repository` 结尾 | 传统命名（`PostgresAlertRepository`）                         |
 * | 3 | **继承了 `TenantRepository`** | 新的基类继承（`PostgresAuditSink extends TenantRepository`） |
 *
 * 第 3 条是关键：重构之后，仓库里**不再所有**仓储都叫 `*Repository`——
 * `postgres-audit-sink.ts` / `postgres-credential-directory.ts` /
 * `postgres-inbound-credential.store.ts` 里的类名分别是
 * `PostgresAuditSink` / `PostgresCredentialDirectory` /
 * `PostgresInboundCredentialStore`。
 * 只按路径和类名判定，这些文件会**整个漏掉**——
 * 而它们恰恰是最需要被管住的那批（写库的地方）。
 *
 * ## 为什么"继承基类"是最可靠的信号
 *
 * 路径与类名都是**约定**，继承是**结构**。
 * 一旦一个类 `extends TenantRepository`，它就已经拿到了
 * `tenantQuery` / `crossTenantQuery`——此时再直调
 * `withTenantTransaction`，就是**主动放弃**基类已经封装好的原语。
 */

/** 仓储命名的路径约定。 */
const REPO_PATH = /(^|[\/])(repositories?|.*\.repository)\b/i;

/**
 * PostgreSQL 实现的文件命名约定：仓库里所有 PostgreSQL 仓储都叫 `postgres-*.ts`
 * （`postgres-alert.repository.ts` / `postgres-audit-sink.ts` /
 * `postgres-credential-directory.ts` / `postgres-idempotency.store.ts` …）。
 *
 * 为什么需要这一条：`postgres-audit-sink.ts` 这类文件**既不在**
 * `repositories/` 目录下、文件名也**不以** `.repository` 结尾——
 * 只看前两条约定会把它们整个漏掉。
 * 而它们恰恰是最需要被管住的那批（直接写库的地方）。
 */
const REPO_IMPL_PATH = /(^|[\/])postgres-[\w.-]*\.ts$/i;

/** 仓储命名的类名约定。 */
const REPO_CLASS = /Repository$/;

/** 共享数据访问层提供的仓储基类。 */
const BASE_CLASS = "TenantRepository";

/**
 * 原语的**定义处**：`packages/db` 自身。
 *
 * 基类内部当然要直接调 `withTenantTransaction`，
 * `row-mapping.ts` 本身就是那些行映射函数的定义处——
 * 定义处不受"禁止自己定义"的约束，否则规则会指向自己。
 */
const DEFINITION_SITE = /(^|[\/])packages[\/]db[\/]/;

/** 是否是原语的定义处（不受规则约束）。 */
function isDefinitionSite(filename) {
  return DEFINITION_SITE.test(filename);
}

/** 路径是否命中仓储命名约定。 */
function isRepositoryPath(filename) {
  return REPO_PATH.test(filename) || REPO_IMPL_PATH.test(filename);
}

/** 取类的名字（匿名类返回空串）。 */
function className(node) {
  const id = node && node.id;
  return id && id.type === "Identifier" ? id.name : "";
}

/** 这个类是否继承了 `TenantRepository`。 */
function extendsBaseClass(node) {
  const sup = node && node.superClass;
  if (!sup) return false;
  if (sup.type === "Identifier") return sup.name === BASE_CLASS;
  if (sup.type === "MemberExpression" && !sup.computed && sup.property.type === "Identifier") {
    return sup.property.name === BASE_CLASS;
  }
  return false;
}

/** 这个类是不是「仓储类」。 */
function isRepositoryClass(node) {
  if (!node) return false;
  return extendsBaseClass(node) || REPO_CLASS.test(className(node));
}

/**
 * 找出离给定节点最近的**类**（声明或表达式）。
 *
 * 注意：遇到**第一个**类就返回，而不是继续往外找——
 * 内层类继承自外层类时，两者都是仓储类，没有区别。
 */
function enclosingClass(node) {
  let current = node.parent;
  while (current) {
    if (current.type === "ClassDeclaration" || current.type === "ClassExpression") {
      return current;
    }
    current = current.parent;
  }
  return null;
}

module.exports = {
  BASE_CLASS,
  DEFINITION_SITE,
  REPO_CLASS,
  REPO_IMPL_PATH,
  REPO_PATH,
  className,
  enclosingClass,
  extendsBaseClass,
  isDefinitionSite,
  isRepositoryClass,
  isRepositoryPath,
};

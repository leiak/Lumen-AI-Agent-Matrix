/**
 * 规范化 JSON（Canonical JSON）。
 *
 * 契约依据：
 *   - `docs/contracts/agent-manifest.md` —— `manifest_hash` 的定义；
 *   - `docs/contracts/error-codes.md` AI-09 / AI-11 —— `idempotency_records.request_hash`
 *     的定义；
 *   - `docs/contracts/orchestration.md` §5.7（O-07：已保存的 DSL 不可修改）——
 *     "结构相同"的判定也走同一套规范化。
 *
 * ## 为什么规范化
 *
 * 直接对 `JSON.stringify(value)` 取哈希，会让**键序不同**的两个等价文档得到不同的 hash：
 * PostgreSQL 的 `JSONB` 会重排键，`JSONB` 取回来再 `stringify` 的结果与写入时不同。
 * 于是"同一个智能体反复注册"会被误判成"版本冲突"，而"存档的 DSL 与提交的 DSL
 * 结构相同"会被误判成"DSL 变了"。两处都是**假阳性**，而且都很难排查。
 *
 * ## 规则
 *
 * ① 对象键按**码点序**排序；
 * ② 不输出任何多余空白；
 * ③ 数组**保持原序**——数组顺序有语义，不能排序；
 * ④ `undefined` 的属性**整个不出现**（与 JSON.stringify 一致）。
 *
 * ## 为什么住在 `protocol`
 *
 * ES-14：`packages/protocol` 是唯一允许被 `apps/` 与 `packages/` 共同依赖的包。
 * 这份规范化被**三处**需要：
 *
 *   - `apps/api` —— `manifest_hash` 与 `idempotency_records.request_hash`；
 *   - `packages/orchestration` —— O-07 的"结构相同"判定。
 *
 * 两边各写一份，迟早会漂移——而漂移的方向是"同一份内容算出两个 hash"。
 */

/** 递归规范化一个 JSON 值。 */
export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const canonical = canonicalize(source[key]);
      if (canonical !== undefined) {
        result[key] = canonical;
      }
    }
    return result;
  }
  return value;
}

/** 规范化后的 JSON 文本（无多余空白、键有序）。 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

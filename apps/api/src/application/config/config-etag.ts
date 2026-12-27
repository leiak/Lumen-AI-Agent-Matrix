/**
 * 配置视图的 `ETag` 计算与比对。
 *
 * **契约依据**：`docs/security/secrets-config.md` §6（ETag 与增量拉取）
 * ——规则 SC-23 ~ SC-26。
 *
 * | 规则     | 内容                                                        |
 * | -------- | ----------------------------------------------------------- |
 * | SC-23    | 指纹对象是**合并后的完整配置**，任何一层变化都会改变 ETag      |
 * | SC-24    | 计算输入**必须**是规范化后的 JSON                              |
 * | SC-25    | `ETag` 由**服务端**生成，客户端只负责原样回传                 |
 * | SC-26    | 条件头与**当前合并结果**比对，而不是与"上次拉取时的结果"比对   |
 *
 * ## 为什么用**弱** ETag（`W/` 前缀）
 *
 * 配置是"语义等价即可"——键序不同、空白不同的两份配置在语义上是一份，
 * 字节级不同的配置也应该拿到同一个 ETag。弱校验正是这个语义
 * （RFC 9110 §8.8.3.2）。用强校验（`"` 前缀）就等于要求**逐字节**相同，
 * 而那会把"序列化差异"变成"缓存永远不命中"。
 *
 * ## 为什么比对要容忍多个候选
 *
 * `If-None-Match` 的语法允许 `If-None-Match: "a", "b"`（客户端手上可能有多个
 * 版本的 ETag）。只按整串相等比较，会把这种合法写法判成"不匹配"，
 * 于是客户端每次都拿全量——正是增量拉取要避免的。
 */

import { createHash } from "node:crypto";
import { canonicalJson } from "@agentvisor/protocol";

import type { JsonObject } from "./config-merge";

/** 弱 ETag 的前缀。 */
const WEAK_PREFIX = "W/";

/** base64url 编码后的截断长度（secrets-config §6.2）。 */
const ETAG_LENGTH = 32;

/**
 * 计算配置视图的 `ETag`。
 *
 * @param items 合并后的配置对象（**已合并**，不是单层）
 */
export function computeConfigETag(items: JsonObject): string {
  const digest = createHash("sha256").update(canonicalJson(items), "utf8").digest("base64url");
  return `${WEAK_PREFIX}${digest.slice(0, ETAG_LENGTH)}`;
}

/**
 * 判断条件头里的 ETag 列表是否命中当前 ETag。
 *
 * 两个条件头共用这一个判定：
 *   - `If-None-Match` 命中 → 返回 `304`（SC-23：未变更时不下发正文）；
 *   - `If-Match` **不**命中 → 返回 `409`（C-144：并发写入的乐观闸门）。
 *
 * 语法细节：
 *   - `*` 命中任何已存在的资源（`If-None-Match` 里就是"资源存在即命中"）；
 *   - 多个候选用逗号分隔，**任一**命中即算命中；
 *   - 比对时忽略强弱前缀（`W/`）——客户端回传什么形式都接受，
 *     因为它只是"我上次看到的那个指纹"（SC-25：客户端不得自行构造，
 *     但服务端也不该因为前缀形式不同就当成没命中）。
 */
export function etagMatches(condition: string | undefined, etag: string): boolean {
  if (condition === undefined) {
    return false;
  }
  const trimmed = condition.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (trimmed === "*") {
    return true;
  }
  const candidates = trimmed.split(",").map((item) => item.trim());
  return candidates.some((candidate) => stripWeakPrefix(candidate) === stripWeakPrefix(etag));
}

/** 去掉弱校验前缀（`W/`），比较其余部分。 */
function stripWeakPrefix(value: string): string {
  return value.startsWith(WEAK_PREFIX) ? value.slice(WEAK_PREFIX.length) : value;
}

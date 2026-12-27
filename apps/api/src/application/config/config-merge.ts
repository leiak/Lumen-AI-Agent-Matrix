/**
 * 配置合并算法（**纯函数**，无 IO、无装饰器）。
 *
 * **契约依据**：`docs/security/secrets-config.md` §2（合并算法）
 * ——**本切片的第一真源**，规则 SC-04 ~ SC-08。
 *
 * | 规则     | 内容                                                   |
 * | -------- | ------------------------------------------------------ |
 * | SC-04    | **数组整体替换**，不按索引合并                          |
 * | SC-05    | 高层的 `null` 覆盖低层值并**删除该键**                  |
 * | SC-06    | deep-merge 只对 **JSON object** 递归                    |
 * | SC-07    | 同层内的多条记录先聚合成**一个对象**再参与合并           |
 * | SC-08    | **所有层都要参与**，空层也要参与                        |
 *
 * ## 为什么这个文件必须**只有一份**
 *
 * 合并算法被两处消费：`GET` 的合并结果、`PUT` 写完后的重新合并。
 * 两处若各写一份，迟早会漂移——而且漂移的方向是"同一个配置算出两个 ETag"，
 * 那会让智能体的增量拉取**永远拿不到 304**（SC-23）。
 * 所以它收敛成一个纯函数模块，两处共用。
 *
 * ## 数组为什么不合并
 *
 * 数组的**顺序有语义**（`["a","b"]` 与 `["b","a"]` 不是一回事），
 * 按下标合并会造出一个"两层都没写过"的第三种数组。
 * 整体替换是唯一不会凭空造出元素的做法（SC-04）。
 */

import type { ConfigItemRow } from "./config.repository";

/** 一个 JSON 对象。 */
export type JsonObject = Record<string, unknown>;

/** 判断是不是"plain object"（排除数组与 `null`）。 */
function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 逐层 deep-merge。
 *
 * @param base 低层（优先级低）
 * @param over 高层（优先级高）
 * @returns 合并结果
 */
export function deepMerge(base: JsonObject, over: JsonObject): JsonObject {
  const out: JsonObject = { ...base };
  for (const [key, value] of Object.entries(over)) {
    // SC-05：高层写 `null` = 删除该键。
    if (value === null) {
      delete out[key];
      continue;
    }
    const existing = out[key];
    // SC-06：只有两侧**都是对象**才递归；数组与标量整体替换（SC-04）。
    out[key] = isJsonObject(existing) && isJsonObject(value) ? deepMerge(existing, value) : value;
  }
  return out;
}

/**
 * 把**同一层**的多条配置项聚合成一个对象（SC-07）。
 *
 * 同层不同记录之间**不存在覆盖关系**——键在 `(tenant_id, scope_type, scope_id)`
 * 内唯一，所以这里只是把"行"摊平成"键 → 值"。
 *
 * `null` 值**保留**（不丢弃）：它是"删除该键"的表达（SC-05），
 * 在这一层丢掉它就等于让低层的值复活。
 */
export function buildScopeObject(items: readonly ConfigItemRow[]): JsonObject {
  const out: JsonObject = {};
  for (const item of items) {
    out[item.key] = item.value_json;
  }
  return out;
}

/**
 * 按层序合并（SC-01 的从低到高顺序）。
 *
 * @param layers 每层已经读出的配置项，**下标小 = 优先级低**
 */
export function mergeLayers(layers: readonly (readonly ConfigItemRow[])[]): JsonObject {
  let merged: JsonObject = {};
  for (const items of layers) {
    // SC-08：空层也参与——它不改变结果，但保证了"高层 null 删除键"的语义
    // 在空层存在时依然成立（跳过长层会让低层的值复活）。
    merged = deepMerge(merged, buildScopeObject(items));
  }
  return merged;
}

/** 参与合并的全部配置项的版本合计。 */
export function sumVersion(layers: readonly (readonly ConfigItemRow[])[]): number {
  let total = 0;
  for (const items of layers) {
    for (const item of items) {
      total += item.version;
    }
  }
  return total;
}

/**
 * 参与合并的全部配置项的最近一次更新时间（ISO-8601 字符串的最大值）。
 *
 * 没有参与任何配置项时返回 `undefined`——**不是**空串，
 * 也不是"现在"：此刻没有任何配置被写过，说"刚刚更新过"是假的。
 */
export function latestUpdatedAt(layers: readonly (readonly ConfigItemRow[])[]): string | undefined {
  let latest: string | undefined;
  for (const items of layers) {
    for (const item of items) {
      if (latest === undefined || item.updated_at > latest) {
        latest = item.updated_at;
      }
    }
  }
  return latest;
}

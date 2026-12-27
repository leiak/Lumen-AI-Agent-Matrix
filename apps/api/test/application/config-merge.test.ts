/**
 * 配置合并算法与 `ETag` —— **纯函数层**（无 IO、无装饰器、无数据库）。
 *
 * 覆盖的契约：
 *   - `docs/security/secrets-config.md` §2（SC-04 ~ SC-08）：
 *     数组整体替换、高层 `null` 删除键、deep-merge 只对 JSON object 递归、
 *     同层先聚合成一个对象、6 层全部参与；
 *   - 同上 §6.2 / §6.3（SC-23 ~ SC-26）：
 *     指纹对象是**合并结果**、输入必须规范化、`ETag` 由服务端生成、
 *     条件头与**当前**合并结果比对。
 *
 * ## 为什么这一层值得单独测
 *
 * 合并算法被两处消费：`GET` 的合并结果、`PUT` 写完后的重新合并。
 * 两处若各写一份，漂移的方向是"同一个配置算出两个 `ETag`"——
 * 那会让智能体的增量拉取**永远拿不到 304**（SC-23）。
 * 所以它是**纯函数**，也是最容易被悄悄改坏的一层。
 *
 * 用例编号：TC-CONFIG-DOM-1 ~ TC-CONFIG-DOM-14。
 */

import {
  buildScopeObject,
  deepMerge,
  latestUpdatedAt,
  mergeLayers,
  sumVersion,
} from "../../src/application/config/config-merge";
import { computeConfigETag, etagMatches } from "../../src/application/config/config-etag";
import type { ConfigItemRow } from "../../src/application/config/config.repository";

/** 造一条配置项行（默认值取到最小可读集）。 */
function item(
  scope_type: ConfigItemRow["scope_type"],
  scope_id: string,
  key: string,
  value_json: unknown,
  version = 1,
  updated_at = "2026-12-27T00:00:00.000Z",
): ConfigItemRow {
  return { scope_type, scope_id, key, value_json, version, updated_at };
}

describe("配置的合并算法", () => {
  it("TC-CONFIG-DOM-1 两侧都是对象时递归合并（SC-06）", () => {
    const merged = deepMerge({ retry: { max: 3, backoff_ms: 100 } }, { retry: { max: 5 } });

    // 低层的 backoff_ms **保留**——只有 object 才递归。
    expect(merged).toEqual({ retry: { max: 5, backoff_ms: 100 } });
  });

  it("TC-CONFIG-DOM-2 数组整体替换，不按下标合并（SC-04）", () => {
    const merged = deepMerge({ tags: ["a", "b"] }, { tags: ["c"] });

    expect(merged).toEqual({ tags: ["c"] });
  });

  it("TC-CONFIG-DOM-3 高层是标量时整体替换底层对象（不做类型混合）", () => {
    const merged = deepMerge({ retry: { max: 3 } }, { retry: 5 });

    expect(merged).toEqual({ retry: 5 });
  });

  it("TC-CONFIG-DOM-4 高层的 null 删除该键（SC-05）", () => {
    const merged = deepMerge({ retry: { max: 3 }, keep: 1 }, { retry: null });

    expect(merged).toEqual({ keep: 1 });
    expect("retry" in merged).toBe(false);
  });

  it("TC-CONFIG-DOM-5 中间层为空时，高层的 null 仍能删除低层的键（SC-05 / SC-08）", () => {
    // 三层：低层有 `retry`，中间层**空**，高层写 `retry: null`。
    // 若实现跳过空层（SC-08 禁止），`retry` 会被低层"复活"。
    const merged = mergeLayers([
      [item("platform", "platform", "retry", { max: 3 })],
      [],
      [item("deployment", "dep_1", "retry", null)],
    ]);

    expect(merged).toEqual({});
    expect("retry" in merged).toBe(false);
  });

  it("TC-CONFIG-DOM-6 同层的多条记录先聚合成一个对象再参与合并（SC-07）", () => {
    const scope = buildScopeObject([
      item("deployment", "dep_1", "timeout_ms", 5000),
      item("deployment", "dep_1", "tags", ["x"]),
    ]);

    expect(scope).toEqual({ timeout_ms: 5000, tags: ["x"] });
  });

  it("TC-CONFIG-DOM-7 同层记录里的 null 值被保留（它是「删除该键」的表达，不能丢）", () => {
    const scope = buildScopeObject([item("deployment", "dep_1", "retry", null)]);

    expect(scope).toEqual({ retry: null });
    expect("retry" in scope).toBe(true);
  });

  it("TC-CONFIG-DOM-8 层序决定优先级：高层覆盖低层（SC-01）", () => {
    const merged = mergeLayers([
      [item("platform", "platform", "mode", "fast")],
      [item("tenant", "tnt_1", "mode", "normal")],
      [item("deployment", "dep_1", "mode", "slow")],
    ]);

    expect(merged).toEqual({ mode: "slow" });
  });

  it("TC-CONFIG-DOM-9 空层参与合并且不改变结果（SC-08）", () => {
    const merged = mergeLayers([
      [item("platform", "platform", "a", 1)],
      [],
      [],
      [item("deployment", "dep_1", "b", 2)],
    ]);

    expect(merged).toEqual({ a: 1, b: 2 });
  });

  it("TC-CONFIG-DOM-10 版本合计是各参与行 version 之和（单调递增）", () => {
    const total = sumVersion([
      [item("platform", "platform", "a", 1, 2)],
      [item("deployment", "dep_1", "b", 2, 3)],
    ]);

    expect(total).toBe(5);
  });

  it("TC-CONFIG-DOM-11 最近更新时间是各行 updated_at 的最大值；没有行则不返回", () => {
    const latest = latestUpdatedAt([
      [item("platform", "platform", "a", 1, 1, "2026-01-01T00:00:00.000Z")],
      [item("deployment", "dep_1", "b", 2, 1, "2026-12-27T00:00:00.000Z")],
    ]);

    expect(latest).toBe("2026-12-27T00:00:00.000Z");
    // 没有参与任何配置项 → **不返回**（不是空串，也不是"现在"）。
    expect(latestUpdatedAt([[], []])).toBeUndefined();
  });
});

describe("配置的 ETag", () => {
  it("TC-CONFIG-DOM-12 同一份配置的不同键序得到同一个 ETag（SC-24：输入必须规范化）", () => {
    const left = computeConfigETag({ a: 1, b: { c: 2, d: 3 } });
    const right = computeConfigETag({ b: { d: 3, c: 2 }, a: 1 });

    expect(left).toBe(right);
    // 弱校验前缀 + 32 位 base64url 片段。
    expect(left).toMatch(/^W\/[A-Za-z0-9_-]{32}$/);
  });

  it("TC-CONFIG-DOM-13 指纹对象是合并结果：任一层变化都会改变 ETag（SC-23）", () => {
    const platform = [item("platform", "platform", "a", 1)];
    const tenant = [item("tenant", "tnt_1", "a", 1)];

    // 合并结果相同（都是 a=1）→ 同一个 ETag。
    expect(computeConfigETag(mergeLayers([platform, tenant]))).toBe(
      computeConfigETag(mergeLayers([platform])),
    );

    // 合并结果不同 → ETag 不同。
    const changed = computeConfigETag(mergeLayers([platform, [item("tenant", "tnt_1", "a", 2)]]));
    expect(changed).not.toBe(computeConfigETag(mergeLayers([platform])));
  });

  it("TC-CONFIG-DOM-14 条件头比对：未给 / 空串不命中，`*` 命中，多候选取任一命中", () => {
    const etag = computeConfigETag({ a: 1 });

    expect(etagMatches(undefined, etag)).toBe(false);
    expect(etagMatches("   ", etag)).toBe(false);
    expect(etagMatches("*", etag)).toBe(true);
    expect(etagMatches(etag, etag)).toBe(true);
    // 客户端回传时可能带上 / 不带弱校验前缀，两种都算命中（SC-25）。
    expect(etagMatches(etag.replace("W/", ""), etag)).toBe(true);
    expect(etagMatches(`"other", ${etag}`, etag)).toBe(true);
    expect(etagMatches("W/other", etag)).toBe(false);
  });
});

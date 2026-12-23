/**
 * 规范化 JSON 与 Manifest 哈希的单元测试。
 *
 * 这些用例守的是 C-16 幂等裁决的**前提**：两个语义等价的 Manifest
 * 必须得到同一个 hash，否则"重复注册"会被误判成"版本冲突"。
 */

import {
  canonicalJson,
  canonicalize,
  computeManifestHash,
} from "../../src/domain/registration/canonical-json";

describe("canonicalize", () => {
  it("对象键按码点序排序", () => {
    expect(JSON.stringify(canonicalize({ b: 1, a: 2, C: 3 }))).toBe('{"C":3,"a":2,"b":1}');
  });

  it("数组保持原序（顺序有语义，不能排序）", () => {
    expect(canonicalJson([3, 1, 2])).toBe("[3,1,2]");
  });

  it("嵌套对象同样排序", () => {
    expect(canonicalJson({ x: { z: 1, a: { q: 1, p: 2 } } })).toBe(
      '{"x":{"a":{"p":2,"q":1},"z":1}}',
    );
  });

  it("undefined 值的属性被丢弃（与 JSON.stringify 语义一致）", () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  it("原始值原样返回", () => {
    expect(canonicalize(42)).toBe(42);
    expect(canonicalize(null)).toBeNull();
    expect(canonicalize("x")).toBe("x");
    expect(canonicalize(true)).toBe(true);
  });
});

describe("canonicalJson", () => {
  it("不输出多余空白", () => {
    expect(canonicalJson({ a: 1, b: [1, 2] })).toBe('{"a":1,"b":[1,2]}');
  });
});

describe("computeManifestHash", () => {
  it("键序不同的等价 Manifest 得到同一个 hash", () => {
    const a = { agent: { name: "x", version: "1.0.0" }, schema_version: "1.1" };
    const b = { schema_version: "1.1", agent: { version: "1.0.0", name: "x" } };
    expect(computeManifestHash(a)).toBe(computeManifestHash(b));
  });

  it("内容不同则 hash 不同", () => {
    const a = { agent: { name: "x" } };
    const b = { agent: { name: "y" } };
    expect(computeManifestHash(a)).not.toBe(computeManifestHash(b));
  });

  it("输出 64 位小写十六进制（SHA-256）", () => {
    expect(computeManifestHash({})).toMatch(/^[0-9a-f]{64}$/);
  });

  it("数组顺序不同则 hash 不同", () => {
    expect(computeManifestHash({ c: [1, 2] })).not.toBe(computeManifestHash({ c: [2, 1] }));
  });
});

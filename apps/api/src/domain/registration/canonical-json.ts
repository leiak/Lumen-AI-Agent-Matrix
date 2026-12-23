/**
 * 规范化 JSON 与 Manifest 哈希。
 *
 * **为什么需要规范化**：`agent_versions.manifest_hash` 是 C-16 幂等裁决的**唯一依据**——
 * "同 agent + 同 version + 同 hash → 幂等成功；同 version 不同 hash → `20002`"。
 * 如果直接对 `JSON.stringify(manifest)` 取哈希，那么**键序不同**的两个等价 Manifest
 * 会得到不同的 hash，同一个智能体反复注册会被误判成"版本冲突"。
 *
 * 规范化规则（与 RFC 8785 JCS 的核心一致）：
 *   ① 对象键按 **码点序**排序；
 *   ② 不输出任何多余空白；
 *   ③ 数组**保持原序**（数组顺序有语义，不能排序）。
 *
 * 哈希用 SHA-256，输出小写十六进制（`agent_versions.manifest_hash` 的存储形式）。
 */

import { createHash } from "node:crypto";

/** 递归规范化一个 JSON 值。 */
export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const canonical = canonicalize(source[key]);
      if (canonical !== undefined) {
        out[key] = canonical;
      }
    }
    return out;
  }
  return value;
}

/** 规范化后的 JSON 文本（无多余空白、键有序）。 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/**
 * 计算任意 JSON 值的内容哈希。
 *
 * 规范化 → SHA-256 → 小写十六进制。`manifest_hash`（C-16）与
 * `idempotency_records.request_hash`（AI-09）都必须走这一个实现：
 * 两边若各自哈希，"写入的 hash"和"比较的 hash"迟早对不上。
 */
export function computeContentHash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

/**
 * 计算 Manifest 的内容哈希。
 *
 * 落库前用它写入 `agent_versions.manifest_hash`，落库后用它做幂等判定——
 * 两侧必须用**同一个函数**，否则"写入的 hash"和"比较的 hash"会不一致。
 */
export function computeManifestHash(manifest: unknown): string {
  return computeContentHash(manifest);
}

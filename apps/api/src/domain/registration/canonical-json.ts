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
 *
 * ## 规范化本身住在 `packages/protocol`
 *
 * 规范化**不是**本 app 私有的——O-07（已保存的 DSL 不可修改）要用它做
 * "结构相同"判定，而那条判定住在 `packages/orchestration`（ES-04 禁止 apps 互相 import）。
 * 两边各写一份，迟早漂移，而漂移的方向是"同一份内容算出两个 hash"。
 * 因此规范化规则下沉到 `packages/protocol`（ES-14 允许的唯一公共底座），
 * 本文件只保留**应用侧**的哈希（SHA-256 需要 `node:crypto`，
 * 而 `protocol` 要能被浏览器端 `apps/console` 引入）。
 */

import { createHash } from "node:crypto";
import { canonicalJson } from "@agentvisor/protocol";

/**
 * 规范化后的 JSON 文本（无多余空白、键有序）。
 *
 * 从 `packages/protocol` 转出——**本文件不再持有第二份实现**。
 */
export { canonicalJson, canonicalize } from "@agentvisor/protocol";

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

/**
 * 测试专用的 argon2id 夹具。
 *
 * ## 为什么需要它
 *
 * 生产路径的 argon2id 参数是**固定的**（`ARGON2_OPTIONS`：
 * `m=65536 KiB, t=3, p=1`，见
 * `apps/api/src/infrastructure/credentials/key-material.ts`），
 * 一次哈希约 64 MiB 内存 + 百毫秒级 CPU。
 *
 * 而**认证语义测试**（分流表、失败原因码、过期/吊销判定）根本不关心
 * 密钥学强度，只关心"校验通过 → 走下一条判定"。如果这些测试也用生产参数，
 * 它们就会在**满载机器**上越过 jest 默认的 5s 门槛：
 * 一次 `argon2.hash`（造夹具）+ 一次 `argon2.verify`（校验），
 * 89 个套件并发跑、再叠上本地 15 个容器的负载，5s 门槛会被顶穿——
 * 这类失败**与被测行为无关**，纯粹是环境噪声，却会让门禁随机变红。
 *
 * 所以：**测试用便宜参数，生产参数一个字都不改**。
 * 便宜夹具与生产校验路径的兼容性由
 * `apps/api/test/infrastructure/key-material.test.ts` 里的
 * "便宜夹具能被生产校验路径接受" 一条断言守住；
 * 生产参数本身被"生产成本不回退" 那条断言守住（见同一文件）。
 *
 * ## 便宜到什么程度
 *
 * `m=8192 KiB, t=1, p=1` —— argon2 的下限区间（RFC 9106 的 m≥8KiB/p、
 * t≥1），单次约 10~20 ms。**只用于测试**，绝不进生产。
 */

import { createHmac } from "node:crypto";
import argon2 from "argon2";

/**
 * 测试专用的 argon2id 参数（**刻意比生产便宜**）。
 *
 * 生产参数见 `ARGON2_OPTIONS`（`apps/api/src/infrastructure/credentials/key-material.ts`）。
 */
export const TEST_ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 8192,
  timeCost: 2,
  parallelism: 1,
} as const;

/** 用**测试参数**哈希 `pepper ‖ plaintext`（与生产 `deriveKeyMaterial` 同构）。 */
export async function hashTestKeyMaterial(pepper: string, plaintext: string): Promise<string> {
  return argon2.hash(`${pepper}${plaintext}`, TEST_ARGON2_OPTIONS);
}

/** 反查列：HMAC-SHA256(pepper, plaintext)，与生产 `deriveKeyMaterial` 同构。 */
export function lookupTestKeyMaterial(pepper: string, plaintext: string): string {
  return createHmac("sha256", pepper).update(plaintext, "utf8").digest("hex");
}

/**
 * 出向密钥的**随机签发**实现。
 *
 * 契约依据：`docs/security/auth-security.md` §5（入向 key 的格式约定）——
 * 出向沿用**同一套**格式约定，只换前缀来源：
 *
 * ```text
 * key        = <前缀>_<4 位十六进制前缀段>_<32 位十六进制随机段>
 * key_prefix = <前缀>_<4 位十六进制前缀段>
 * ```
 *
 * 例：`sk_live_ab12_9f3c…`（前缀 `sk_live`）。
 *
 * ## 为什么前缀段只有 4 位
 *
 * 前缀段是**给人看**的：控制台列表里一列前缀，方便运维在工单里口头比对
 * "是 `sk_live_ab12` 这把吗"。它**不参与任何反查**（反查走 `key_lookup`，
 * 见 C-71），所以长度与熵都不需要高；真正的强度来自后面 32 位随机段
 * （128 bit，密码学安全随机）。
 *
 * ## 前缀归一
 *
 * 配置值（`AUTH_OUTBOUND_KEY_PREFIX`，默认 `sk_`）末尾的下划线会被去掉，
 * 拼接时再补一个下划线——避免拼出 `sk__ab12` 这种双下划线。
 */

import { randomBytes } from "node:crypto";

import type {
  IssuedOutboundKey,
  OutboundKeyIssuer,
} from "../../application/credentials/outbound-key-issuer";

/** 前缀段长度（十六进制字符数）。 */
const PREFIX_SEGMENT_LENGTH = 4;

/** 随机段长度（十六进制字符数）。 */
const RANDOM_SEGMENT_LENGTH = 32;

/**
 * 归一化前缀：去掉末尾的下划线。
 *
 * `sk_` → `sk`；`sk` → `sk`；`""` → `""`（空前缀时 key 退化成 `<4hex>_<32hex>`，
 * 不产生前导下划线）。
 */
function normalizePrefix(prefix: string): string {
  return prefix.replace(/_+$/, "");
}

/** 随机生成指定长度的十六进制串。 */
function randomHex(length: number): string {
  return randomBytes(Math.ceil(length / 2))
    .toString("hex")
    .slice(0, length);
}

/** 随机签发出向密钥。 */
export class RandomOutboundKeyIssuer implements OutboundKeyIssuer {
  private readonly prefix: string;

  constructor(prefix: string) {
    this.prefix = normalizePrefix(prefix);
  }

  /**
   * 签发一把新的出向密钥。
   *
   * 这里**没有异步 I/O**——随机源是进程内的 CSPRNG，密钥服务不参与
   * （出向密钥由平台自己生成，不需要向 KMS 索取）。端口声明为 `Promise`
   * 是为了与 Vault 实现保持同一形状（未来若引入外部随机源不必改端口），
   * 所以这里显式 `Promise.resolve` 而不是 `async`。
   */
  issue(): Promise<IssuedOutboundKey> {
    const segment = randomHex(PREFIX_SEGMENT_LENGTH);
    const random = randomHex(RANDOM_SEGMENT_LENGTH);

    // 空前缀时不带前导下划线（否则 key 会以 `_` 开头）。
    const keyPrefix = this.prefix === "" ? segment : `${this.prefix}_${segment}`;
    const key = `${keyPrefix}_${random}`;

    return Promise.resolve({ key, key_prefix: keyPrefix });
  }
}

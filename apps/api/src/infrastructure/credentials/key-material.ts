/**
 * 入向密钥材料的**共用**生成与派生逻辑。
 *
 * 契约依据：`docs/security/auth-security.md` §5.1（Agent Key 格式）、
 * §5.4.1（bootstrap key 发放流程）、`docs/security/secrets-config.md` §4.3、
 * 规则 AS-14 / C-71。
 *
 * ## 为什么抽出来
 *
 * 智能体级 Agent Key 与租户级 bootstrap key 的**存储、哈希、请求头完全一致**，
 * 只有"挂在谁身上、有效期谁说了算"不同。密钥材料这一层如果各写一份，
 * 两份就会各自漂移——而密钥材料的漂移是**静默**的：一边改了 pepper 的拼接方式，
 * 另一边还在用旧算法，于是旧凭证集体失效而没有任何编译错误。
 *
 * 所以这一层**只有一份实现**，两个签发器都调它。
 *
 * ## 两列各司其职（C-71）
 *
 * ```text
 * key_lookup = HMAC-SHA256(key = pepper, message = 明文 key)   ← 确定性，可索引，反查用
 * key_hash   = argon2id(password = pepper ‖ 明文 key)          ← 盐随机，只用于校验
 * ```
 *
 * `node-argon2` 没有原生 pepper 参数，因此 pepper 以「拼进密码材料」的方式生效 ——
 * argon2id 的输入是 `pepper ‖ 明文 key`。pepper **不入库**，丢失 pepper 等于
 * 所有已签发的入向凭证全部作废（只能整体轮换重发）。
 */

import { createHmac, randomBytes } from "node:crypto";
import argon2 from "argon2";

/** argon2id 参数（OWASP 推荐区间；`parallelism=1` 避免并发下的线程放大）。 */
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 1,
} as const;

/** 前缀段长度（十六进制字符数）。 */
const PREFIX_SEGMENT_LENGTH = 4;
/** 随机段长度（十六进制字符数）= 128 bit 熵。 */
const RANDOM_SEGMENT_LENGTH = 32;

/** 密钥材料的派生结果。 */
export interface KeyMaterial {
  /** argon2id 哈希（盐随机，只用于校验）。 */
  readonly key_hash: string;
  /** HMAC-SHA256(pepper, 明文)，确定性反查值。 */
  readonly key_lookup: string;
}

/** 一把新生成的密钥及其展示前缀。 */
export interface GeneratedKey {
  /** 明文。 */
  readonly key: string;
  /** 展示用前缀（**不参与反查**）。 */
  readonly key_prefix: string;
}

/**
 * 生成一把新密钥。
 *
 * ```text
 * key        = <prefix>_<4 位十六进制前缀段>_<32 位十六进制随机段>
 * key_prefix = <prefix>_<4 位十六进制前缀段>
 * ```
 *
 * 配置值末尾的下划线先去掉，避免默认前缀 `ak_` 拼出 `ak__ab12` 这种双下划线。
 *
 * 前缀段只是**展示与人工比对**用的短标识，**不参与反查**——它只有 16 bit，
 * 用它反查等于把候选集放大到 6 万多次 argon2id 校验（C-71 已裁决）。
 */
export function generateKey(keyPrefix: string): GeneratedKey {
  const prefixSegment = randomBytes(PREFIX_SEGMENT_LENGTH / 2).toString("hex");
  const randomSegment = randomBytes(RANDOM_SEGMENT_LENGTH / 2).toString("hex");
  const normalized = keyPrefix.replace(/_+$/, "");
  const keyPrefixSegment = `${normalized}_${prefixSegment}`;
  return { key: `${keyPrefixSegment}_${randomSegment}`, key_prefix: keyPrefixSegment };
}

/**
 * 由明文密钥派生两列材料。
 *
 * argon2id 的输入是 `pepper ‖ 明文 key`；HMAC 的密钥是 `pepper`、消息是明文 key。
 */
export async function deriveKeyMaterial(pepper: string, plaintext: string): Promise<KeyMaterial> {
  const keyHash = await argon2.hash(`${pepper}${plaintext}`, ARGON2_OPTIONS);
  const keyLookup = createHmac("sha256", pepper).update(plaintext, "utf8").digest("hex");
  return { key_hash: keyHash, key_lookup: keyLookup };
}

/**
 * 校验一把入向密钥。
 *
 * 反查走 `key_lookup`（确定性 HMAC，命中索引），校验走 `key_hash`
 * （argon2id）。两步缺一不可：只用哈希无法定位，只用 lookup 等于没有密码学保护。
 */
export async function verifyKeyMaterial(
  pepper: string,
  candidate: {
    readonly key_hash: string;
    readonly key_lookup: string;
  },
  plaintext: string,
): Promise<boolean> {
  const lookup = createHmac("sha256", pepper).update(plaintext, "utf8").digest("hex");
  if (lookup !== candidate.key_lookup) {
    return false;
  }
  try {
    // `verify` 不接受 `hash` 的参数集（`type` / `memoryCost` …）——
    // argon2id 的参数与盐都编码在哈希串里，校验时只需给出明文。
    return await argon2.verify(candidate.key_hash, `${pepper}${plaintext}`);
  } catch {
    // 哈希串损坏 / 参数不匹配时 argon2 会抛错——一律当作校验失败。
    return false;
  }
}

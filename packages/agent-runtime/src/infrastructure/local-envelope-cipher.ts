/**
 * 本地信封加密实现（`KMS_PROVIDER=local`）。
 *
 * 契约依据：`docs/security/secrets-config.md` §4.2（信封加密流程）、
 * `docs/operations/config-env.md` §8（`KMS_PROVIDER=local` + `KMS_LOCAL_MASTER_KEY_FILE`）、
 * 规则 SC-15（密钥服务不可用**不得**降级硬解）、SC-16（轮换周期由配置驱动）。
 *
 * ## 为什么生产是 Vault、这里是本地文件
 *
 * 生产环境走 Vault Transit：KEK 永不离开 KMS。本地 / dev 环境没有 Vault，
 * 于是用**主密钥文件**扮演 KEK 的角色——KEK 仍然**从不离开本进程**，
 * 只是它的来源是文件而不是 KMS。信封结构与生产完全一致，
 * 所以本地跑出来的密文结构与生产一致（生产换 KEK 时旧密文仍可解）。
 *
 * ## 封装格式
 *
 * ```text
 * 0        : 0x01                格式版本
 * 1..2     : uint16 BE          wrapped_dek 长度
 * 3..      : wrapped_dek        nonce(12) | encrypted_dek(32) | tag(16)   —— 用 KEK 包裹
 * 之后     : nonce(12) | ciphertext_body | tag(16)                        —— 用 DEK 加密
 * ```
 *
 * 两段的尾部 16 字节都是 GCM 认证标签；`ciphertext_body` 长度等于明文长度。
 * 两次加密各用一把随机 nonce，互不复用。
 *
 * ## KEK 轮换
 *
 * `kek_id` 记录的是**包裹 DEK 时用的那把 KEK**。KEK 轮换后，
 * 旧密文仍能用**旧 KEK**解开（`kek_id` 指路），业务密文**不需要重加密**
 * ——这正是"密文与主密钥分离"（`ciphertext` / `kek_id` 两列）的意义。
 *
 * ## 它的家
 *
 * 本文件住在 `@agentvisor/agent-runtime`——信封加密同时服务 api 直调与
 * 编排 agent 节点（ES-04 / ES-14）。信封格式**只有一处定义**是刻意的：
 * 格式改一次而两处不同步，旧密文会在一边可解、另一边解不开。
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import type { SealedSecret, SecretCipher } from "../application/secret-cipher";

/** 密文格式版本。 */
const FORMAT_VERSION = 0x01;

/** AES-256-GCM 的 nonce 长度。 */
const NONCE_LENGTH = 12;

/** AES-256-GCM 的认证标签长度。 */
const TAG_LENGTH = 16;

/** DEK / KEK 的字节长度（AES-256）。 */
const KEY_LENGTH = 32;

/** 本地信封加密的构造参数。 */
export interface LocalEnvelopeCipherOptions {
  /** KEK 标识（`KMS_VAULT_TRANSIT_KEY`，如 `agentvisor-kek`）。 */
  readonly kekId: string;
  /** 主密钥文件路径（`KMS_LOCAL_MASTER_KEY_FILE`）。 */
  readonly masterKeyFile: string;
}

/**
 * 本地信封加密器。
 *
 * **每次操作都重新读主密钥文件**：规则 SC-15 明令"不得降级为用旧缓存硬解"——
 * 文件被换掉 / 被删掉时，行为必须立刻跟着变，而不是继续用内存里的旧 KEK。
 */
export class LocalEnvelopeCipher implements SecretCipher {
  constructor(private readonly options: LocalEnvelopeCipherOptions) {}

  async seal(plaintext: string, aad: string): Promise<SealedSecret> {
    const kek = await this.loadKek();
    const dek = randomBytes(KEY_LENGTH);

    // ① 用 KEK 包裹 DEK
    //    `encrypt` 只返回 `ciphertext | tag`，nonce 必须由调用方自己拼进密文——
    //    否则解封时无从知道用哪把 nonce。
    const dekNonce = randomBytes(NONCE_LENGTH);
    const wrappedDek = encrypt(kek, dekNonce, dek, aad);

    // ② 用 DEK 加密密钥本体
    const bodyNonce = randomBytes(NONCE_LENGTH);
    const body = encrypt(dek, bodyNonce, Buffer.from(plaintext, "utf8"), aad);

    const header = Buffer.alloc(3);
    header.writeUInt8(FORMAT_VERSION, 0);
    // 记录的是 **wrapped_dek 区** 的长度（含 nonce），不是 `encrypt` 的返回值长度。
    header.writeUInt16BE(NONCE_LENGTH + wrappedDek.length, 1);

    return {
      ciphertext: Buffer.concat([header, dekNonce, wrappedDek, bodyNonce, body]),
      kek_id: this.options.kekId,
    };
  }

  async open(sealed: SealedSecret, aad: string): Promise<string> {
    const kek = await this.loadKek();
    const blob = sealed.ciphertext;

    if (blob.length < 3 + NONCE_LENGTH + TAG_LENGTH + KEY_LENGTH + NONCE_LENGTH + TAG_LENGTH) {
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "出向密文格式非法");
    }
    if (blob.readUInt8(0) !== FORMAT_VERSION) {
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "出向密文版本不支持");
    }
    const wrappedDekLength = blob.readUInt16BE(1);
    const wrappedDekEnd = 3 + wrappedDekLength;
    if (wrappedDekLength < NONCE_LENGTH + TAG_LENGTH + KEY_LENGTH || wrappedDekEnd > blob.length) {
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "出向密文格式非法");
    }

    try {
      // ① 用 KEK 拆出 DEK
      //    wrapped_dek 区布局同样是 `nonce(12) | ciphertext | tag(16)`——tag 固定在尾部。
      const wrappedRegion = blob.subarray(3, wrappedDekEnd);
      const dek = decrypt(
        kek,
        wrappedRegion.subarray(0, NONCE_LENGTH),
        wrappedRegion.subarray(wrappedRegion.length - TAG_LENGTH),
        wrappedRegion.subarray(NONCE_LENGTH, wrappedRegion.length - TAG_LENGTH),
        aad,
      );
      // ② 用 DEK 拆出密钥本体
      //    body 区布局是 `nonce(12) | ciphertext | tag(16)`——tag 固定在**最后 16 字节**，
      //    ciphertext 长度不定（等于明文长度），所以只能从尾部切。
      const bodyNonce = blob.subarray(wrappedDekEnd, wrappedDekEnd + NONCE_LENGTH);
      const bodyRest = blob.subarray(wrappedDekEnd + NONCE_LENGTH);
      const bodyTag = bodyRest.subarray(bodyRest.length - TAG_LENGTH);
      const body = bodyRest.subarray(0, bodyRest.length - TAG_LENGTH);
      return decrypt(dek, bodyNonce, bodyTag, body, aad).toString("utf8");
    } catch {
      // 认证标签不匹配 = 密文被改过 / AAD 对不上 / KEK 不对。
      // 这是**数据完整性**问题，不是"密钥服务不可用"——重试没有意义。
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "出向密文解密失败");
    }
  }

  // ------------------------------------------------------------------ 内部

  /**
   * 读取主密钥材料。
   *
   * 读不到 / 内容不是合法密钥 → `50007 SECRET_UNAVAILABLE`（SC-15）。
   * 错误信息里**不含**密钥材料本身。
   *
   * 用异步文件读而不是 `readFileSync`：密钥加解密在请求路径上，
   * 同步读文件会阻塞事件循环——一次几百微秒的 I/O 在高并发下会被放大。
   */
  private async loadKek(): Promise<Buffer> {
    let raw: string;
    try {
      raw = await readFile(this.options.masterKeyFile, "utf8");
    } catch {
      throw new PlatformError(ERROR_CODES.SECRET_UNAVAILABLE, "密钥服务不可用");
    }
    const material = parseKeyMaterial(raw);
    if (material === null) {
      throw new PlatformError(ERROR_CODES.SECRET_UNAVAILABLE, "密钥服务不可用");
    }
    return material;
  }
}

/** AES-256-GCM 加密，返回 `ciphertext | tag`。 */
function encrypt(key: Buffer, nonce: Buffer, plaintext: Buffer, aad: string): Buffer {
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([body, cipher.getAuthTag()]);
}

/** AES-256-GCM 解密（`ciphertext | tag`）。 */
function decrypt(key: Buffer, nonce: Buffer, tag: Buffer, ciphertext: Buffer, aad: string): Buffer {
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * 解析主密钥文件内容。
 *
 * 支持两种常见写法：**十六进制**（64 个 hex 字符）与 **base64**。
 * 解析不出 32 字节就返回 `null`——调用方按"密钥服务不可用"处理。
 */
function parseKeyMaterial(raw: string): Buffer | null {
  const text = raw.trim();
  if (text.length === 0) {
    return null;
  }
  if (/^[0-9a-fA-F]{64}$/.test(text)) {
    return Buffer.from(text, "hex");
  }
  const decoded = Buffer.from(text, "base64");
  if (
    decoded.length === KEY_LENGTH &&
    decoded.toString("base64").replace(/=+$/, "") === text.replace(/=+$/, "")
  ) {
    return decoded;
  }
  return null;
}

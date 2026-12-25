/**
 * Vault Transit 信封加密实现（`KMS_PROVIDER=vault`）。
 *
 * 契约依据：`docs/security/secrets-config.md` §4.2（信封加密流程）、
 * `docs/operations/config-env.md` §8（`KMS_PROVIDER=vault` + `KMS_VAULT_*`）、
 * 规则 SC-15（密钥服务不可用**不得**降级硬解）、SC-16（轮换周期由配置驱动）。
 *
 * ## 信封结构（与 `KMS_PROVIDER=local` **完全一致**）
 *
 * ```text
 * 0        : 0x01                格式版本
 * 1..2     : uint16 BE          wrapped_dek 长度（字节）
 * 3..      : wrapped_dek        Vault Transit 密文串（UTF-8 字节）
 * 之后     : nonce(12) | ciphertext | tag(16)      —— 用 DEK 加密
 * ```
 *
 * 两段布局与本地实现一致，是刻意的：**密文结构不随 KMS 提供方变化**，
 * 于是"生产换 KEK 时旧密文仍可解"这条性质在两种提供方下都成立。
 *
 * ## 明文永不出进程
 *
 * 业务明文只在本地用 DEK 加密；发给 Vault 的**只有 DEK**。
 * Vault 看到的是一把数据密钥，不是任何一把业务密钥。
 *
 * ## KEK 轮换
 *
 * `kek_id` 记的是 Transit key 名。Vault 的 Transit 密文自带版本号
 * （`vault:v1:…`），KEK 轮换后旧密文仍能用**同一个 key 名**解开——
 * 所以 `kek_id` 是"指路"的，密文本身不因轮换而失效。
 *
 * ## 失败一律是 `50007`
 *
 * 网络异常、非 2xx、响应形状不对——**全部**映射成 `50007 SECRET_UNAVAILABLE`。
 * 理由：从平台视角看，都是"密钥服务没把它该做的事做完"；
 * 真正的根因进日志，客户端只拿到一个可重试的码。
 * 绝**不**降级成"用缓存里的旧 DEK 硬解"（SC-15）。
 *
 * ## 它的家
 *
 * 与 `local-envelope-cipher.ts` 同居 `@agentvisor/agent-runtime`（ES-04 / ES-14）：
 * 两种 KMS 提供方的**信封结构必须逐字节一致**，拆开就会漂移。
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import type { SealedSecret, SecretCipher } from "../application/secret-cipher";

/** 密文格式版本。 */
const FORMAT_VERSION = 0x01;

/** AES-256-GCM 的 nonce 长度。 */
const NONCE_LENGTH = 12;

/** AES-256-GCM 的认证标签长度。 */
const TAG_LENGTH = 16;

/** DEK 的字节长度（AES-256）。 */
const KEY_LENGTH = 32;

/** Vault 的认证方式。 */
export type VaultAuthMethod = "approle" | "token";

/** Vault Transit 信封加密的构造参数。 */
export interface VaultTransitEnvelopeCipherOptions {
  /** Vault 地址（如 `http://vault:8200`）。 */
  readonly addr: string;
  /** Transit key 名（KEK）。 */
  readonly transitKey: string;
  /** 认证方式。 */
  readonly authMethod: VaultAuthMethod;
  /** AppRole RoleID（`approle` 时必填）。 */
  readonly roleId?: string | undefined;
  /** AppRole SecretID（`approle` 时必填）。 */
  readonly secretId?: string | undefined;
  /** 直连 Token（`token` 时必填；**仅限** local/dev）。 */
  readonly token?: string | undefined;
}

/** Vault 的一次 Transit 调用结果。 */
interface TransitCallResult<T> {
  readonly data: T;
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
 * Vault Transit 客户端。
 *
 * 只负责"把 DEK 交给 Vault 保管 / 取回来"，不碰业务明文。
 */
class VaultTransitClient {
  /** AppRole 登录得到的 token（进程内缓存）。 */
  private cachedToken: string | undefined;

  constructor(private readonly options: VaultTransitEnvelopeCipherOptions) {}

  /** 用 Transit key 加密一段数据，返回 Vault 的密文串。 */
  async encrypt(data: Buffer): Promise<string> {
    const result = await this.call<TransitCallResult<{ ciphertext: string }>>(
      `/v1/transit/encrypt/${encodeURIComponent(this.options.transitKey)}`,
      { plaintext: data.toString("base64") },
    );
    const ciphertext = result.data?.ciphertext;
    if (typeof ciphertext !== "string" || ciphertext.length === 0) {
      throw new PlatformError(ERROR_CODES.SECRET_UNAVAILABLE, "密钥服务不可用");
    }
    return ciphertext;
  }

  /** 用 Transit key 解密一段数据。 */
  async decrypt(ciphertext: string): Promise<Buffer> {
    const result = await this.call<TransitCallResult<{ plaintext: string }>>(
      `/v1/transit/decrypt/${encodeURIComponent(this.options.transitKey)}`,
      { ciphertext },
    );
    const plaintext = result.data?.plaintext;
    if (typeof plaintext !== "string") {
      throw new PlatformError(ERROR_CODES.SECRET_UNAVAILABLE, "密钥服务不可用");
    }
    return Buffer.from(plaintext, "base64");
  }

  // ------------------------------------------------------------------ 内部

  /** 调一次 Vault API（带上 token）。 */
  private async call<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const token = await this.resolveToken();
    return (await this.fetch(path, token, body)) as T;
  }

  /** 拿到可用 token：直连 token 或 AppRole 登录。 */
  private async resolveToken(): Promise<string> {
    if (this.options.authMethod === "token") {
      if (this.options.token === undefined || this.options.token.length === 0) {
        throw new PlatformError(ERROR_CODES.SECRET_UNAVAILABLE, "密钥服务不可用");
      }
      return this.options.token;
    }
    if (this.cachedToken !== undefined) {
      return this.cachedToken;
    }
    const roleId = this.options.roleId;
    const secretId = this.options.secretId;
    if (roleId === undefined || secretId === undefined) {
      throw new PlatformError(ERROR_CODES.SECRET_UNAVAILABLE, "密钥服务不可用");
    }
    const result = await this.fetch("/v1/auth/approle/login", undefined, {
      role_id: roleId,
      secret_id: secretId,
    });
    const auth = (result as { auth?: { client_token?: string } }).auth;
    const clientToken = auth?.client_token;
    if (typeof clientToken !== "string" || clientToken.length === 0) {
      throw new PlatformError(ERROR_CODES.SECRET_UNAVAILABLE, "密钥服务不可用");
    }
    this.cachedToken = clientToken;
    return clientToken;
  }

  /** 发一次 HTTP 请求；任何异常都归一成 `50007`。 */
  private async fetch(
    path: string,
    token: string | undefined,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await globalThis.fetch(`${this.options.addr.replace(/\/+$/, "")}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token === undefined ? {} : { "X-Vault-Token": token }),
        },
        body: JSON.stringify(body),
      });
    } catch {
      // 网络异常 / 连接被拒 —— 密钥服务不可用。
      throw new PlatformError(ERROR_CODES.SECRET_UNAVAILABLE, "密钥服务不可用");
    }
    if (!response.ok) {
      throw new PlatformError(ERROR_CODES.SECRET_UNAVAILABLE, "密钥服务不可用");
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new PlatformError(ERROR_CODES.SECRET_UNAVAILABLE, "密钥服务不可用");
    }
    return parsed;
  }
}

/** Vault Transit 信封加密器。 */
export class VaultTransitEnvelopeCipher implements SecretCipher {
  private readonly client: VaultTransitClient;

  constructor(private readonly options: VaultTransitEnvelopeCipherOptions) {
    this.client = new VaultTransitClient(options);
  }

  async seal(plaintext: string, aad: string): Promise<SealedSecret> {
    // ① 生成 DEK，交给 Vault 保管。
    const dek = randomBytes(KEY_LENGTH);
    const wrappedDek = await this.client.encrypt(dek);

    // ② 用 DEK 在本地加密业务明文——**明文不出进程**。
    const bodyNonce = randomBytes(NONCE_LENGTH);
    const body = encrypt(dek, bodyNonce, Buffer.from(plaintext, "utf8"), aad);

    const wrappedBytes = Buffer.from(wrappedDek, "utf8");
    const header = Buffer.alloc(3);
    header.writeUInt8(FORMAT_VERSION, 0);
    header.writeUInt16BE(wrappedBytes.length, 1);

    return {
      ciphertext: Buffer.concat([header, wrappedBytes, bodyNonce, body]),
      kek_id: this.options.transitKey,
    };
  }

  async open(sealed: SealedSecret, aad: string): Promise<string> {
    const blob = sealed.ciphertext;
    if (blob.length < 3 + NONCE_LENGTH + TAG_LENGTH) {
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "出向密文格式非法");
    }
    if (blob.readUInt8(0) !== FORMAT_VERSION) {
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "出向密文版本不支持");
    }
    const wrappedDekLength = blob.readUInt16BE(1);
    const wrappedDekEnd = 3 + wrappedDekLength;
    if (wrappedDekLength === 0 || wrappedDekEnd + NONCE_LENGTH + TAG_LENGTH > blob.length) {
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "出向密文格式非法");
    }

    // ① 从 Vault 取回 DEK。
    const wrappedDek = blob.subarray(3, wrappedDekEnd).toString("utf8");
    const dek = await this.client.decrypt(wrappedDek);
    if (dek.length !== KEY_LENGTH) {
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "出向密文格式非法");
    }

    try {
      // ② 用 DEK 拆出密钥本体。
      const bodyNonce = blob.subarray(wrappedDekEnd, wrappedDekEnd + NONCE_LENGTH);
      const bodyRest = blob.subarray(wrappedDekEnd + NONCE_LENGTH);
      const bodyTag = bodyRest.subarray(bodyRest.length - TAG_LENGTH);
      const body = bodyRest.subarray(0, bodyRest.length - TAG_LENGTH);
      return decrypt(dek, bodyNonce, bodyTag, body, aad).toString("utf8");
    } catch {
      // 认证标签不匹配 = 密文被改过 / AAD 对不上 / DEK 不对。
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "出向密文解密失败");
    }
  }
}

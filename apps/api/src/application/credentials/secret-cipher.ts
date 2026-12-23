/**
 * 信封加密端口（Port）。
 *
 * 契约依据：`docs/security/secrets-config.md` §4.2（信封加密流程）、
 * `docs/security/auth-security.md` §6.1（出向 = 信封加密）。
 *
 * ## 为什么是端口而不是工具函数
 *
 * 信封加密依赖 **KMS / Vault**——一个**外部系统**（ES-12：只有 infrastructure 层
 * 可以碰外部系统）。用例层只认"能把明文封起来 / 把密文拆开"这件事，
 * 具体用 Vault Transit 还是本地 KEK 文件，是基础设施层的选择。
 *
 * ## AAD：把密文钉在它所属的行上
 *
 * `aad`（附加认证数据）在加解密时都必须一致，且**不加密**、只参与认证。
 * 这里传入 `"{tenant_id}:{credential_id}"`：密文被复制到别的租户 / 别的凭证行上时，
 * GCM 认证标签校验失败 → 解密报错。这比"解密出来再看是不是合法的 key"更早一步挡住。
 */

/** 封装结果。 */
export interface SealedSecret {
  /** 信封密文（字节）。 */
  readonly ciphertext: Buffer;
  /** 主密钥标识（KEK id）——KEK 轮换时靠它找到旧 KEK。 */
  readonly kek_id: string;
}

/** 信封加密端口。 */
export interface SecretCipher {
  /** 封装明文。 */
  seal(plaintext: string, aad: string): Promise<SealedSecret>;
  /** 解封密文。密钥服务不可用时抛 `50007 SECRET_UNAVAILABLE`（SC-15：不降级硬解）。 */
  open(sealed: SealedSecret, aad: string): Promise<string>;
}

/**
 * 自举凭证（bootstrap key）的签发实现。
 *
 * **作用面**：租户（AS-29）。它是**租户级**的共享密钥——一把 key 覆盖该租户下
 * 多个智能体的首次注册。
 *
 * **明文只在这里存在一次**：本方法返回的 `key` 由用例原样放进签发响应，
 * 之后既不落库，也不进日志，更不进审计详情（ADR-0006 §29 / ES-61）。
 *
 * ## 格式
 *
 * 与智能体级 Agent Key **完全同构**（同一个 `X-Agent-Key` 头、同一套存储列）：
 *
 * ```text
 * key        = <AUTH_AGENT_KEY_PREFIX>_<4 位十六进制前缀段>_<32 位十六进制随机段>
 * key_prefix = <AUTH_AGENT_KEY_PREFIX>_<4 位十六进制前缀段>
 * ```
 *
 * 两者在 HTTP 层不可区分是**有意的**：区分靠服务端反查到的
 * `type` × `scope` 组合（AS-01 §1.1 的分流表），而不是靠密钥的外观。
 * 靠外观区分会制造"看起来是 bootstrap 就一定是 bootstrap"的错觉——
 * 真正的判定必须来自库里那一行。
 *
 * ## 有效期不由本层决定（AS-30）
 *
 * 签发器**只接受**已经算好的 `expires_at`。它不读配置、也不提供"永不过期"
 * 的选项——有效期上限由用例层从 `AUTH_BOOTSTRAP_KEY_TTL_SEC` 推导后传入，
 * 保证"服务端定死"这条规则只有一个实现点。
 */

import { newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  BootstrapCredentialIssueRequest,
  BootstrapCredentialIssuer,
  IssuedBootstrapCredential,
} from "../../application/credentials/bootstrap-credential-issuer";
import { deriveKeyMaterial, generateKey } from "./key-material";

/** 签发器的构造参数。 */
export interface BootstrapKeyIssuerOptions {
  /** argon2id / HMAC 共用的 pepper（≥ 32 字节）。 */
  readonly pepper: string;
  /** Key 前缀（如 `ak_live`）。 */
  readonly keyPrefix: string;
}

export class Argon2BootstrapKeyIssuer implements BootstrapCredentialIssuer {
  constructor(private readonly options: BootstrapKeyIssuerOptions) {
    if (options.pepper.length < 32) {
      throw new Error("AUTH_AGENT_KEY_PEPPER 至少需要 32 字节，拒绝使用弱 pepper。");
    }
    if (options.keyPrefix.length === 0) {
      throw new Error("AUTH_AGENT_KEY_PREFIX 不能为空。");
    }
  }

  /** 签发一把新的自举凭证。 */
  async issue(
    _ctx: RequestContext,
    input: BootstrapCredentialIssueRequest,
  ): Promise<IssuedBootstrapCredential> {
    const generated = generateKey(this.options.keyPrefix);
    const material = await deriveKeyMaterial(this.options.pepper, generated.key);

    return {
      credential_id: newId("credential"),
      key: generated.key,
      key_prefix: generated.key_prefix,
      key_hash: material.key_hash,
      key_lookup: material.key_lookup,
      expires_at: input.expires_at,
    };
  }
}

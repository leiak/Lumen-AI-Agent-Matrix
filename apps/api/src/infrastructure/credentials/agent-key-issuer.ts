/**
 * 入向 Agent Key 的签发实现。
 *
 * **方向**：入向 = 智能体 → 平台。智能体持有明文，平台侧只存
 * `key_hash` / `key_lookup` / `key_prefix`（C-15 / C-71 / AS-14）。
 *
 * **明文只在这里存在一次**：本函数返回的 `key` 由用例原样放进注册响应，
 * 之后既不落库，也不进日志，更不进审计详情（ADR-0006 §29 / ES-61）。
 *
 * ## 格式
 *
 * ```text
 * key        = <AUTH_AGENT_KEY_PREFIX>_<4 位十六进制前缀段>_<32 位十六进制随机段>
 * key_prefix = <AUTH_AGENT_KEY_PREFIX>_<4 位十六进制前缀段>
 * ```
 *
 * 例（`AUTH_AGENT_KEY_PREFIX=ak_live`）：`key = ak_live_ab12_<32 hex>`，
 * `key_prefix = ak_live_ab12`（auth-security §5.1）。
 *
 * 前缀段只是**展示与人工比对**用的短标识，**不参与反查**——它只有 16 bit，
 * 用它反查等于把候选集放大到 6 万多次 argon2id 校验（C-71 已裁决）。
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
 * 所有已签发的 Agent Key 全部作废（只能整体轮换重发）。
 */

import { newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  InboundCredentialIssueRequest,
  InboundCredentialIssuer,
  IssuedInboundCredential,
} from "../../application/credentials/inbound-credential-issuer";
import { deriveKeyMaterial, generateKey, verifyKeyMaterial } from "./key-material";

/** 签发器的构造参数。 */
export interface AgentKeyIssuerOptions {
  /** argon2id / HMAC 共用的 pepper（≥ 32 字节）。 */
  readonly pepper: string;
  /** Key 前缀（如 `ak_live`）。 */
  readonly keyPrefix: string;
  /** 默认有效期（秒）。 */
  readonly defaultTtlSeconds: number;
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
}

export class Argon2AgentKeyIssuer implements InboundCredentialIssuer {
  constructor(private readonly options: AgentKeyIssuerOptions) {
    if (options.pepper.length < 32) {
      throw new Error("AUTH_AGENT_KEY_PEPPER 至少需要 32 字节，拒绝使用弱 pepper。");
    }
    if (!options.keyPrefix.startsWith("ak_")) {
      throw new Error("AUTH_AGENT_KEY_PREFIX 必须以 `ak_` 开头，否则不满足 §5.1 的格式约束。");
    }
  }

  /** 签发一把新的入向 Agent Key。 */
  async issue(
    _ctx: RequestContext,
    input: InboundCredentialIssueRequest,
  ): Promise<IssuedInboundCredential> {
    const now = this.options.now?.() ?? new Date();
    // 密钥材料（随机段、argon2id、HMAC）与自举凭证**共用**同一份实现——
    // 见 `key-material.ts` 的文件头说明：这一层漂移是静默的。
    const generated = generateKey(this.options.keyPrefix);
    const material = await deriveKeyMaterial(this.options.pepper, generated.key);

    return {
      credential_id: newId("credential"),
      type: "api_key",
      key: generated.key,
      key_prefix: generated.key_prefix,
      key_hash: material.key_hash,
      key_lookup: material.key_lookup,
      expires_at: resolveExpiry(input, now, this.options.defaultTtlSeconds),
    };
  }
}

/**
 * 决定这张凭证的到期时刻。
 *
 * 三种输入（端口 `InboundCredentialIssueRequest.expires_at`）：
 *
 *   - `undefined`（缺省）→ 按 `ttlSeconds` 推导；`ttlSeconds ≤ 0` 用平台默认；
 *   - `null` → **永不过期**；
 *   - ISO 字符串 → **原样采用**。
 *
 * 轮换入向凭证时走第三条：把旧凭证的到期时刻原样继承给新凭证——
 * 轮换既不得延长也不得缩短寿命。
 */
function resolveExpiry(
  input: InboundCredentialIssueRequest,
  now: Date,
  defaultTtlSeconds: number,
): string | undefined {
  if (input.expires_at === null) {
    return undefined;
  }
  if (input.expires_at !== undefined) {
    return input.expires_at;
  }
  const ttlSeconds = input.ttlSeconds > 0 ? input.ttlSeconds : defaultTtlSeconds;
  return new Date(now.getTime() + ttlSeconds * 1000).toISOString();
}

/**
 * 校验一把入向 Agent Key。
 *
 * 反查走 `key_lookup`（确定性 HMAC，命中索引），校验走 `key_hash`
 * （argon2id，恒定时间比较）。两步缺一不可：只用哈希无法定位，
 * 只用 lookup 等于没有密码学保护。
 *
 * 实现与自举凭证**共用** `key-material.ts` 里的同一段逻辑——
 * 两种 key 的材料派生方式必须完全一致，否则"用 bootstrap key 校验"会
 * 在只有智能体级凭证的场景里失效。
 */
export async function verifyInboundAgentKey(
  pepper: string,
  candidate: {
    readonly key_hash: string;
    readonly key_lookup: string;
  },
  plaintext: string,
): Promise<boolean> {
  return verifyKeyMaterial(pepper, candidate, plaintext);
}

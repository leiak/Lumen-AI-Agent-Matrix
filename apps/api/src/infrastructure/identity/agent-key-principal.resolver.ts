/**
 * `X-Agent-Key` → 认证主体。
 *
 * 契约依据：`docs/security/auth-security.md` §1.1（同一头承载两种语义）、
 * §2.1（Agent Key 定位原则）、§3（失败原因码）、AS-03（禁止互相降级）。
 *
 * ## 分流表（AS-01 §1.1）
 *
 * ```text
 * type      scope     结果
 * bootstrap tenant    → agent_bootstrap 主体（可注册）
 * api_key   agent     → agent 主体（可心跳/上报）
 * api_key   tenant    → 非法组合，40008
 * bootstrap agent     → 非法组合，40008
 * ```
 *
 * ## 判定顺序（刻意如此）
 *
 * ```text
 * 1. 反查凭证行            → 查不到 = not_found
 * 2. argon2id 校验         → 失败 = malformed
 * 3. 吊销 / 过期判定       → revoked / expired
 * 4. type × scope 合法性   → 非法组合 = malformed
 * 5. 分流成 agent_bootstrap / agent 主体
 * ```
 *
 * **为什么先校验密码学、再看状态**：反查是按 `key_lookup`（HMAC）命中的，
 * 命中就说明调用方**持有**这把 key（`key_lookup` 由 key 派生）。
 * 但"持有"不等于"持有的是库里那把"——还需要 argon2id 那一道。
 * 把状态判定放在校验**之后**，是为了不把"这把 key 被吊销了吗"变成一个
 * **无需持有 key 也能问**的状态探测接口：
 * 猜 key 的人拿不到 `key_lookup` 命中，也就永远到不了状态判定那一步。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import type { AuthenticatedPrincipal } from "../../application/auth/principal";
import type { InboundCredentialStore } from "../../application/auth/inbound-credential.store";
import { readAgentKey } from "../../interface/http/request-headers";
import { verifyInboundAgentKey } from "../credentials/agent-key-issuer";

/** 构造参数。 */
export interface AgentKeyPrincipalResolverOptions {
  /** pepper（≥32 字节）。 */
  readonly pepper: string;
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
}

export class AgentKeyPrincipalResolver {
  constructor(
    private readonly store: InboundCredentialStore,
    private readonly options: AgentKeyPrincipalResolverOptions,
  ) {}

  /** 从请求头解析 `X-Agent-Key` 并分流成主体。 */
  async resolve(
    headers: Record<string, string | string[] | undefined>,
  ): Promise<AuthenticatedPrincipal> {
    const key = readAgentKey(headers);
    if (key === undefined) {
      throw new PlatformError(ERROR_CODES.UNAUTHENTICATED, "缺少 X-Agent-Key");
    }

    const record = await this.store.findByPresentedKey(key);
    if (record === null) {
      throw this.invalid("Agent Key 不存在", "not_found");
    }

    // 先做密码学校验：未通过就还没资格知道这把 key 的状态。
    const verified = await verifyInboundAgentKey(
      this.options.pepper,
      { key_hash: record.key_hash, key_lookup: record.key_lookup },
      key,
    );
    if (!verified) {
      throw this.invalid("Agent Key 校验失败", "malformed");
    }

    if (record.status === "revoked") {
      throw this.invalid("Agent Key 已吊销", "revoked");
    }
    if (record.status === "expired") {
      throw this.invalid("Agent Key 已过期", "expired");
    }
    const now = this.options.now?.() ?? new Date();
    if (record.expires_at !== undefined && new Date(record.expires_at).getTime() <= now.getTime()) {
      throw this.invalid("Agent Key 已过期", "expired");
    }

    // type × scope 分流（AS-01 §1.1）。
    if (record.type === "bootstrap" && record.scope === "tenant") {
      return {
        principal_type: "agent_bootstrap",
        // 主体是**凭证 id**：租户在 tenant_id 字段里，主体本身不等于租户。
        subject: record.id,
        tenant_id: record.tenant_id,
        agent_id: undefined,
        credential_id: record.id,
      };
    }
    if (record.type === "api_key" && record.scope === "agent" && record.agent_id !== undefined) {
      return {
        principal_type: "agent",
        // 主体是**被绑定到的 agent_id**——服务端反查得到，不信任路径参数（AS-07）。
        subject: record.agent_id,
        tenant_id: record.tenant_id,
        agent_id: record.agent_id,
        credential_id: record.id,
      };
    }
    // 其余组合：非法组合（api_key+tenant / bootstrap+agent / mtls），
    // 或 agent 级凭证缺 agent_id。DDL 的 CHECK 已经让这些行存不进来，
    // 这里再挡一道是为了"库里存了脏数据"时也不至于放行。
    throw this.invalid("Agent Key 的 type/scope 组合非法", "malformed");
  }

  /** `40008 AGENT_KEY_INVALID`（401）。 */
  private invalid(message: string, reason: string): PlatformError {
    return new PlatformError(ERROR_CODES.AGENT_KEY_INVALID, message, { reason });
  }
}

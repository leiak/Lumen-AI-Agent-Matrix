/**
 * 出向凭证解析的 PostgreSQL 实现（信封解封）。
 *
 * 契约依据：
 *   - `docs/security/auth-security.md` §6.1（出向凭证 = 信封加密）、
 *     §6.4（出向密钥格式）；
 *   - `docs/security/secrets-config.md` §4.2（信封加密流程）；
 *   - `docs/conflict-ledger.md` C-15（入向 / 出向拆两表）。
 *
 * ## 两种形态
 *
 * | 形态                 | 库里有什么                       | 平台能做什么               |
 * | -------------------- | -------------------------------- | -------------------------- |
 * | **自持**（self-hosted）| `ciphertext` + `kek_id`          | 解封出明文，调用时带上       |
 * | **托管**（managed）  | 只有 `secret_ref`（明文在密钥服务） | **解不开**——密钥服务未接入   |
 *
 * 托管形态在本实现里返回 `null` → 调用方判 `20003 CREDENTIAL_INVALID`。
 * 这不是"失败"，而是"**尚未接入**"：接上密钥服务后走同一端口，不改调用方。
 *
 * ## AAD 把密文钉在它所属的行上
 *
 * 解封时传 `aad = "{tenant_id}:{credential_id}"`：密文被复制到别的租户 / 别的
 * 凭证行上时，GCM 认证标签校验失败 → 解封报错。比"解出来再看是不是合法的 key"
 * 更早一步挡住。
 *
 * ## 明文只在内存里
 *
 * 解封出来的明文**不写日志、不进审计、不进错误详情**（ES-61 / A-14 / SC-11）。
 * 本文件不做任何日志输出——包括"解封失败"也不打印密文。
 *
 * ## 它的家
 *
 * 本文件住在 `@agentvisor/agent-runtime`——出向凭证解析同时服务 api 直调与
 * 编排 agent 节点（ES-04 / ES-14）。
 */

import type { Pool } from "pg";
import { TenantRepository } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type { SecretCipher } from "../application/secret-cipher";
import type { OutboundAuthType } from "../domain/outbound-auth";
import type { OutboundAuth, OutboundCredentialResolver } from "../application/outbound-credential";

/** `agent_credentials_outbound` 的行形状。 */
interface OutboundCredentialRow {
  readonly id: string;
  readonly type: string;
  readonly secret_ref: string;
  /** 自持形态才有；托管形态为 `null`。 */
  readonly ciphertext: Buffer | null;
  readonly kek_id: string | null;
}

/**
 * 出向凭证查询。
 *
 * `secret_ref` 与 `type` 都是**可选**的匹配条件：Manifest 声明了 `secret_ref`
 * 就按它精确匹配，没声明就取该智能体最新的一条 `active` 凭证。
 */
const CREDENTIAL_SQL = `
  SELECT id, type, secret_ref, ciphertext, kek_id
    FROM agent_credentials_outbound
   WHERE tenant_id = $1
     AND agent_id = $2
     AND status = 'active'
     AND ($3::text IS NULL OR secret_ref = $3)
     AND ($4::text IS NULL OR type = $4)
   ORDER BY created_at DESC
   LIMIT 1`;

export class PostgresOutboundCredentialResolver
  extends TenantRepository
  implements OutboundCredentialResolver
{
  constructor(
    pool: Pool,
    private readonly cipher: SecretCipher,
  ) {
    super(pool);
  }

  async resolve(
    ctx: RequestContext,
    request: {
      readonly agent_id: string;
      readonly auth_type: OutboundAuthType;
      readonly secret_ref: string | undefined;
    },
  ): Promise<OutboundAuth | null> {
    // 只查库（事务内），**解封放在事务外**——KMS 调用不能占着数据库事务。
    const row = await this.tenantQuery(ctx, async (client) => {
      const result = await client.query<OutboundCredentialRow>(CREDENTIAL_SQL, [
        ctx.tenant_id,
        request.agent_id,
        request.secret_ref ?? null,
        request.auth_type === "none" ? null : request.auth_type,
      ]);
      return result.rows[0];
    });

    if (row === undefined) {
      return null;
    }

    // 托管形态：明文在密钥服务里，尚未接入 → 没有可用凭证。
    if (row.ciphertext === null || row.ciphertext === undefined) {
      return null;
    }

    const secret = await this.cipher.open(
      { ciphertext: row.ciphertext, kek_id: row.kek_id ?? "" },
      `${ctx.tenant_id}:${row.id}`,
    );

    return {
      type: normalizeAuthType(row.type),
      // 请求头名由 Manifest 的 `auth.header` 决定（应用层补齐），
      // 凭证表本身不记录头名。
      header_name: undefined,
      secret,
    };
  }
}

/** 把库里的 `type` 约束在枚举内。 */
function normalizeAuthType(value: string): OutboundAuthType {
  if (value === "api_key" || value === "oauth2" || value === "mtls") {
    return value;
  }
  return "none";
}

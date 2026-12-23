/**
 * 出向凭证仓储的 PostgreSQL 实现。
 *
 * 契约依据：`docs/data/database-ddl.sql` 的 `agent_credentials_outbound`、
 * `docs/security/secrets-config.md` §4.3（两张凭证表）、§5（轮换）。
 *
 * ## 强制约束
 *
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行；
 *   ④ **表里没有明文列**——`ciphertext` 是信封密文，`kek_id` 指路 KEK。
 *      仓储层**没有任何一条 SQL** 会写入密钥本体。
 *
 * ## 轮换是一个事务
 *
 * 轮换 = 旧凭证立即作废 + 新凭证落库。这两件事必须原子，否则会出现
 * "凭证全丢"或"同一把密钥同时可用两次"。所以仓储暴露 `rotate` 而不是两个方法。
 *
 * 乐观锁：旧凭证的 UPDATE 带 `status = 'active'` 条件。两个人同时点轮换时，
 * 后一次会命中 0 行 → 返回 `false` → 用例层按当前状态报错。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  OutboundCredentialRecord,
  OutboundCredentialRepository,
  OutboundCredentialRotation,
} from "../../application/credentials/outbound-credential.repository";
import type {
  OutboundCredentialStatus,
  OutboundCredentialType,
} from "../../domain/credentials/outbound-credential";

/** `agent_credentials_outbound` 的行形状。 */
interface OutboundCredentialRow {
  readonly id: string;
  readonly agent_id: string;
  readonly type: string;
  readonly secret_ref: string;
  readonly ciphertext: Buffer | null;
  readonly kek_id: string | null;
  readonly key_prefix: string;
  readonly status: string;
  readonly expires_at: Date | string | null;
  readonly last_used_at: Date | string | null;
  readonly revoked_at: Date | string | null;
  readonly rotated_from: string | null;
  readonly created_at: Date | string;
}

/** 显式列清单（ES-54：禁 `SELECT *`）。 */
const OUTBOUND_CREDENTIAL_COLUMNS = `id, agent_id, type, secret_ref, ciphertext, kek_id,
                                      key_prefix, status, expires_at, last_used_at,
                                      revoked_at, rotated_from, created_at`;

/** 把 `TIMESTAMPTZ` 归一成 ISO 字符串。 */
function toIso(value: Date | string | null): string | undefined {
  if (value === null) {
    return undefined;
  }
  return value instanceof Date ? value.toISOString() : value;
}

/** 行 → 只读投影。 */
function toRecord(row: OutboundCredentialRow): OutboundCredentialRecord {
  return {
    credential_id: row.id,
    agent_id: row.agent_id,
    type: row.type as OutboundCredentialType,
    secret_ref: row.secret_ref,
    ciphertext: row.ciphertext,
    kek_id: row.kek_id,
    key_prefix: row.key_prefix,
    status: row.status as OutboundCredentialStatus,
    expires_at: toIso(row.expires_at),
    last_used_at: toIso(row.last_used_at),
    revoked_at: toIso(row.revoked_at),
    rotated_from: row.rotated_from ?? undefined,
    created_at: toIso(row.created_at) ?? "",
  };
}

export class PostgresOutboundCredentialRepository implements OutboundCredentialRepository {
  constructor(private readonly pool: Pool) {}

  async findById(
    ctx: RequestContext,
    agentId: string,
    credentialId: string,
  ): Promise<OutboundCredentialRecord | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<OutboundCredentialRow>(
        `SELECT ${OUTBOUND_CREDENTIAL_COLUMNS}
           FROM agent_credentials_outbound
          WHERE tenant_id = $1
            AND agent_id = $2
            AND id = $3
          LIMIT 1`,
        [ctx.tenant_id, agentId, credentialId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toRecord(row);
    });
  }

  async insert(ctx: RequestContext, row: OutboundCredentialRecord): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `INSERT INTO agent_credentials_outbound
           (id, tenant_id, agent_id, type, secret_ref, ciphertext, kek_id, key_prefix,
            status, expires_at, last_used_at, revoked_at, rotated_from, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          row.credential_id,
          ctx.tenant_id,
          row.agent_id,
          row.type,
          row.secret_ref,
          row.ciphertext,
          row.kek_id,
          row.key_prefix,
          row.status,
          row.expires_at ?? null,
          row.last_used_at ?? null,
          row.revoked_at ?? null,
          row.rotated_from ?? null,
          ctx.subject,
          row.created_at,
        ],
      );
    });
  }

  async rotate(ctx: RequestContext, rotation: OutboundCredentialRotation): Promise<boolean> {
    const { agent_id: agentId, credential_id: credentialId, replacement } = rotation;
    return this.tenantQuery(ctx, async (client) => {
      // ① 旧凭证立即作废（乐观锁：只有仍是 active 的行才可能被改）。
      const revoked = await client.query(
        `UPDATE agent_credentials_outbound
            SET status = 'revoked',
                revoked_at = now()
          WHERE tenant_id = $1
            AND agent_id = $2
            AND id = $3
            AND status = 'active'`,
        [ctx.tenant_id, agentId, credentialId],
      );
      if (revoked.rowCount !== 1) {
        // 并发轮换已生效（或已被吊销）——不插入新凭证。
        return false;
      }

      // ② 新凭证落库。
      await client.query(
        `INSERT INTO agent_credentials_outbound
           (id, tenant_id, agent_id, type, secret_ref, ciphertext, kek_id, key_prefix,
            status, expires_at, last_used_at, revoked_at, rotated_from, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          replacement.credential_id,
          ctx.tenant_id,
          replacement.agent_id,
          replacement.type,
          replacement.secret_ref,
          replacement.ciphertext,
          replacement.kek_id,
          replacement.key_prefix,
          replacement.status,
          replacement.expires_at ?? null,
          replacement.last_used_at ?? null,
          replacement.revoked_at ?? null,
          replacement.rotated_from ?? null,
          ctx.subject,
          replacement.created_at,
        ],
      );
      return true;
    });
  }

  async revoke(
    ctx: RequestContext,
    agentId: string,
    credentialId: string,
    revokedAt: string,
  ): Promise<boolean> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query(
        `UPDATE agent_credentials_outbound
            SET status = 'revoked',
                revoked_at = $4
          WHERE tenant_id = $1
            AND agent_id = $2
            AND id = $3
            AND status = 'active'`,
        [ctx.tenant_id, agentId, credentialId, revokedAt],
      );
      // 影响 0 行 = 该凭证已不是 active（幂等命中，由用例层判定）。
      return result.rowCount === 1;
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

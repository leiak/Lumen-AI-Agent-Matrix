/**
 * 入向凭证仓储的 PostgreSQL 实现。
 *
 * 契约依据：`docs/data/database-ddl.sql` 的 `agent_credentials_inbound`、
 * `docs/security/auth-security.md` §5（Agent Key 生命周期）、§8（轮换与双活窗口）。
 *
 * ## 强制约束
 *
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行；
 *   ④ **表里没有明文列**——仓储层**没有任何一条 SQL** 会写入密钥本体。
 *
 * ## 轮换与出向相反：旧凭证**不被作废**
 *
 * 出向轮换把旧凭证 `status` 改成 `revoked`；入向轮换**不改** `status`，
 * 而是把旧凭证的 `expires_at` **缩短**到双活窗口的截止时刻：
 *
 * ```text
 * UPDATE agent_credentials_inbound
 *    SET expires_at = $4
 *  WHERE … AND status = 'active' AND (expires_at IS NULL OR expires_at > now())
 * ```
 *
 * 于是窗口内旧凭证仍是 `active`（新旧均有效），窗口过后按 `expires_at`
 * **惰性收敛**为 `expired`——不需要后台作业去扫表改状态。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  InboundCredentialRecord,
  InboundCredentialRepository,
  InboundCredentialRotation,
} from "../../application/credentials/inbound-credential.repository";
import type {
  InboundCredentialStatus,
  InboundCredentialType,
} from "../../domain/credentials/inbound-credential";

/** `agent_credentials_inbound` 的行形状。 */
interface InboundCredentialRow {
  readonly id: string;
  readonly agent_id: string;
  readonly type: string;
  readonly scope: string;
  readonly key_hash: string;
  readonly key_lookup: string;
  readonly key_prefix: string;
  readonly status: string;
  readonly expires_at: Date | string | null;
  readonly last_used_at: Date | string | null;
  readonly revoked_at: Date | string | null;
  readonly rotated_from: string | null;
  readonly created_at: Date | string;
}

/** 显式列清单（ES-54：禁 `SELECT *`）。 */
const INBOUND_CREDENTIAL_COLUMNS = `id, agent_id, type, scope, key_hash, key_lookup,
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
function toRecord(row: InboundCredentialRow): InboundCredentialRecord {
  return {
    credential_id: row.id,
    agent_id: row.agent_id,
    type: row.type as InboundCredentialType,
    scope: row.scope === "tenant" ? "tenant" : "agent",
    key_hash: row.key_hash,
    key_lookup: row.key_lookup,
    key_prefix: row.key_prefix,
    status: row.status as InboundCredentialStatus,
    expires_at: toIso(row.expires_at),
    last_used_at: toIso(row.last_used_at),
    revoked_at: toIso(row.revoked_at),
    rotated_from: row.rotated_from ?? undefined,
    created_at: toIso(row.created_at) ?? "",
  };
}

export class PostgresInboundCredentialRepository implements InboundCredentialRepository {
  constructor(private readonly pool: Pool) {}

  async findById(
    ctx: RequestContext,
    agentId: string,
    credentialId: string,
  ): Promise<InboundCredentialRecord | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<InboundCredentialRow>(
        `SELECT ${INBOUND_CREDENTIAL_COLUMNS}
           FROM agent_credentials_inbound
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

  async insert(ctx: RequestContext, row: InboundCredentialRecord): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `INSERT INTO agent_credentials_inbound
           (id, tenant_id, agent_id, type, scope, key_hash, key_lookup, key_prefix,
            status, expires_at, last_used_at, revoked_at, rotated_from, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          row.credential_id,
          ctx.tenant_id,
          row.agent_id,
          row.type,
          row.scope,
          row.key_hash,
          row.key_lookup,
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

  async rotate(ctx: RequestContext, rotation: InboundCredentialRotation): Promise<boolean> {
    const { agent_id: agentId, credential_id: credentialId, replacement } = rotation;
    return this.tenantQuery(ctx, async (client) => {
      // ① 旧凭证：只缩短 `expires_at`，**不改 status**——双活窗口内新旧均有效。
      //    乐观锁：只有仍是 active 且尚未到期的行才可能被改。
      const shortened = await client.query(
        `UPDATE agent_credentials_inbound
            SET expires_at = $4
          WHERE tenant_id = $1
            AND agent_id = $2
            AND id = $3
            AND status = 'active'
            AND (expires_at IS NULL OR expires_at > now())`,
        [ctx.tenant_id, agentId, credentialId, rotation.old_expires_at],
      );
      if (shortened.rowCount !== 1) {
        // 并发轮换已生效（或已被吊销）——不插入新凭证。
        return false;
      }

      // ② 新凭证落库。
      await client.query(
        `INSERT INTO agent_credentials_inbound
           (id, tenant_id, agent_id, type, scope, key_hash, key_lookup, key_prefix,
            status, expires_at, last_used_at, revoked_at, rotated_from, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          replacement.credential_id,
          ctx.tenant_id,
          replacement.agent_id,
          replacement.type,
          replacement.scope,
          replacement.key_hash,
          replacement.key_lookup,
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
        `UPDATE agent_credentials_inbound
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

/**
 * 凭证目录（PostgreSQL 读模型）的实现。
 *
 * 契约依据：`docs/data/database-ddl.sql` 的 `agent_credentials_inbound` /
 * `agent_credentials_outbound`、`docs/platform/console-views.md` §4 与 §5.5。
 *
 * ## 一次查询算完"两张表当成一个集合"
 *
 * 两张表各自排序、各自分页，**合起来**的"第 N 页"不是"各自第 N 页"的并集。
 * 所以合并是一条 UNION 查询：在数据库里一次完成全局排序、全局 LIMIT/OFFSET、
 * 全局 COUNT。若在应用层拼两页，深分页就要把每个方向各拉 `offset + page_size` 行，
 * 数据量被无谓放大一个数量级。
 *
 * ## 读模型即白名单
 *
 * 这个实现**只 SELECT 展示字段**——`key_hash` / `key_lookup` / `ciphertext` /
 * `kek_id` / `secret_ref` 这些列根本不出现在 SQL 里。
 * 也就是说"列表泄漏密钥"在这条路径上**结构上不可能**发生，
 * 而不是靠调用方自觉不取。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type { CredentialDirectory } from "../../application/credentials/credential-directory";
import type {
  CredentialDirection,
  CredentialView,
} from "../../application/credentials/credential-view";

/** 目录返回的行形状。 */
interface CredentialDirectoryRow {
  readonly id: string;
  readonly agent_id: string;
  readonly direction: string;
  readonly type: string;
  readonly key_prefix: string;
  readonly status: string;
  readonly expires_at: Date | string | null;
  readonly last_used_at: Date | string | null;
  readonly created_at: Date | string;
}

/**
 * 两张表的 UNION 子查询。
 *
 * **只 SELECT 展示字段**——没有 `key_hash` / `key_lookup` / `ciphertext` /
 * `kek_id` / `secret_ref`（读模型即白名单）。
 *
 * `direction` 用字面量给出（`'outbound'` / `'inbound'`），
 * 两张表的其余列同名同序，UNION 之后可以直接当一张表用。
 */
const CREDENTIAL_UNION = `
    SELECT id, agent_id, 'outbound' AS direction, type, key_prefix, status,
           expires_at, last_used_at, created_at
      FROM agent_credentials_outbound
     WHERE tenant_id = $1 AND agent_id = $2
    UNION ALL
    SELECT id, agent_id, 'inbound' AS direction, type, key_prefix, status,
           expires_at, last_used_at, created_at
      FROM agent_credentials_inbound
     WHERE tenant_id = $1 AND agent_id = $2`;

/** 把 `TIMESTAMPTZ` 归一成 ISO 字符串。 */
function toIso(value: Date | string | null): string | undefined {
  if (value === null) {
    return undefined;
  }
  return value instanceof Date ? value.toISOString() : value;
}

/** 行 → 视图。 */
function toView(row: CredentialDirectoryRow): CredentialView {
  return {
    id: row.id,
    agent_id: row.agent_id,
    direction: row.direction as CredentialDirection,
    type: row.type,
    key_prefix: row.key_prefix,
    status: row.status,
    expires_at: toIso(row.expires_at),
    last_used_at: toIso(row.last_used_at),
    created_at: toIso(row.created_at) ?? "",
  };
}

export class PostgresCredentialDirectory implements CredentialDirectory {
  constructor(private readonly pool: Pool) {}

  async findById(
    ctx: RequestContext,
    agentId: string,
    credentialId: string,
  ): Promise<CredentialView | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<CredentialDirectoryRow>(
        `SELECT id, agent_id, direction, type, key_prefix, status,
                expires_at, last_used_at, created_at
           FROM (${CREDENTIAL_UNION}) AS u
          WHERE u.id = $3
          LIMIT 1`,
        [ctx.tenant_id, agentId, credentialId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toView(row);
    });
  }

  async listByAgent(
    ctx: RequestContext,
    agentId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: CredentialView[]; total: number }> {
    const offset = (page - 1) * pageSize;
    return this.tenantQuery(ctx, async (client) => {
      const countResult = await client.query<{ total: number }>(
        `SELECT COUNT(*)::int AS total
           FROM (${CREDENTIAL_UNION}) AS u`,
        [ctx.tenant_id, agentId],
      );
      const result = await client.query<CredentialDirectoryRow>(
        `SELECT id, agent_id, direction, type, key_prefix, status,
                expires_at, last_used_at, created_at
           FROM (${CREDENTIAL_UNION}) AS u
          ORDER BY created_at DESC, id DESC
          LIMIT $3 OFFSET $4`,
        [ctx.tenant_id, agentId, pageSize, offset],
      );
      return {
        items: result.rows.map(toView),
        total: countResult.rows[0]?.total ?? 0,
      };
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

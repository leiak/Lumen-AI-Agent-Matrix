/**
 * 自举凭证仓储的 PostgreSQL 实现。
 *
 * 契约依据：`docs/data/database-ddl.sql` 的 `agent_credentials_inbound`、
 * `docs/security/auth-security.md` §5.4.1（发放流程）。
 *
 * ## 强制约束
 *
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行；
 *   ④ **表里没有明文列**——仓储层**没有任何一条 SQL** 会写入密钥本体。
 *
 * ## 三条与智能体级凭证不同的口径
 *
 *   - `agent_id` 恒写 `NULL`（DDL CHECK：`bootstrap + tenant → agent_id IS NULL`）；
 *   - `type` / `scope` 恒写 `bootstrap` / `tenant`（AS-29）；
 *   - 列表按**租户**而不是项目——凭证的作用面是租户，路径里的 `project_id`
 *     只决定"谁能看"与"审计归到哪个项目"。
 *
 * ## 吊销**立即**生效
 *
 * 与智能体级入向凭证相反：智能体级轮换是"缩短旧凭证的 `expires_at`"，
 * 而 bootstrap 的吊销是直接 `status='revoked'`——因为 bootstrap **没有双活窗口**
 * （AS-31：双活窗口解决的是"智能体换钥需要时间"，而 bootstrap 由平台侧管理）。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  BootstrapCredentialRecord,
  BootstrapCredentialRepository,
} from "../../application/credentials/bootstrap-credential.repository";
import type { BootstrapCredentialStatus } from "../../domain/credentials/bootstrap-credential";

/** `agent_credentials_inbound` 的行形状。 */
interface BootstrapCredentialRow {
  readonly id: string;
  readonly type: string;
  readonly scope: string;
  readonly key_hash: string;
  readonly key_lookup: string;
  readonly key_prefix: string;
  readonly status: string;
  readonly expires_at: Date | string | null;
  readonly last_used_at: Date | string | null;
  readonly revoked_at: Date | string | null;
  readonly created_at: Date | string;
}

/** 显式列清单（ES-54：禁 `SELECT *`）。 */
const BOOTSTRAP_CREDENTIAL_COLUMNS = `id, type, scope, key_hash, key_lookup, key_prefix,
                                      status, expires_at, last_used_at, revoked_at, created_at`;

/** 列表用的展示列（读模型即白名单——哈希与反查值**不出现在**列表 SQL 里）。 */
const BOOTSTRAP_LIST_COLUMNS = `id, type, scope, key_prefix, status, expires_at,
                                 last_used_at, revoked_at, created_at`;

/** 把 `TIMESTAMPTZ` 归一成 ISO 字符串。 */
function toIso(value: Date | string | null): string | undefined {
  if (value === null) {
    return undefined;
  }
  return value instanceof Date ? value.toISOString() : value;
}

/** 行 → 只读投影。 */
function toRecord(row: BootstrapCredentialRow): BootstrapCredentialRecord {
  return {
    credential_id: row.id,
    type: "bootstrap",
    scope: "tenant",
    key_hash: row.key_hash,
    key_lookup: row.key_lookup,
    key_prefix: row.key_prefix,
    status: row.status as BootstrapCredentialStatus,
    expires_at: toIso(row.expires_at) ?? "",
    last_used_at: toIso(row.last_used_at),
    revoked_at: toIso(row.revoked_at),
    created_at: toIso(row.created_at) ?? "",
  };
}

export class PostgresBootstrapCredentialRepository implements BootstrapCredentialRepository {
  constructor(private readonly pool: Pool) {}

  async insert(ctx: RequestContext, row: BootstrapCredentialRecord): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      // `agent_id` / `type` / `scope` 三个值写成 **SQL 字面量**而不是占位符：
      // 它们恒为 `NULL` / `bootstrap` / `tenant`（AS-29 + DDL CHECK），
      // 写成字面量，"这三列取不了别的值"就是**结构性**的事实，
      // 而不是"调用方恰好传对了"。其余的值仍然是参数。
      await client.query(
        `INSERT INTO agent_credentials_inbound
           (id, tenant_id, agent_id, type, scope, key_hash, key_lookup, key_prefix,
            status, expires_at, last_used_at, revoked_at, rotated_from, created_by, created_at)
         VALUES ($1, $2, NULL, 'bootstrap', 'tenant', $3, $4, $5,
                 $6, $7, NULL, NULL, NULL, $8, $9)`,
        [
          row.credential_id,
          ctx.tenant_id,
          row.key_hash,
          row.key_lookup,
          row.key_prefix,
          row.status,
          row.expires_at,
          ctx.subject,
          row.created_at,
        ],
      );
    });
  }

  async findById(
    ctx: RequestContext,
    credentialId: string,
  ): Promise<BootstrapCredentialRecord | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<BootstrapCredentialRow>(
        `SELECT ${BOOTSTRAP_CREDENTIAL_COLUMNS}
           FROM agent_credentials_inbound
          WHERE tenant_id = $1
            AND id = $2
            AND type = 'bootstrap'
            AND scope = 'tenant'
          LIMIT 1`,
        [ctx.tenant_id, credentialId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toRecord(row);
    });
  }

  async list(
    ctx: RequestContext,
    page: number,
    pageSize: number,
  ): Promise<{ items: BootstrapCredentialRecord[]; total: number }> {
    const offset = (page - 1) * pageSize;
    return this.tenantQuery(ctx, async (client) => {
      const countResult = await client.query<{ total: number }>(
        `SELECT COUNT(*)::int AS total
           FROM agent_credentials_inbound
          WHERE tenant_id = $1
            AND type = 'bootstrap'
            AND scope = 'tenant'`,
        [ctx.tenant_id],
      );
      const result = await client.query<BootstrapCredentialRow>(
        `SELECT ${BOOTSTRAP_LIST_COLUMNS}
           FROM agent_credentials_inbound
          WHERE tenant_id = $1
            AND type = 'bootstrap'
            AND scope = 'tenant'
          ORDER BY created_at DESC, id DESC
          LIMIT $2 OFFSET $3`,
        [ctx.tenant_id, pageSize, offset],
      );
      return {
        items: result.rows.map(toRecord),
        total: countResult.rows[0]?.total ?? 0,
      };
    });
  }

  async revoke(ctx: RequestContext, credentialId: string, revokedAt: string): Promise<boolean> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query(
        `UPDATE agent_credentials_inbound
            SET status = 'revoked',
                revoked_at = $3
          WHERE tenant_id = $1
            AND id = $2
            AND type = 'bootstrap'
            AND scope = 'tenant'
            AND status = 'active'`,
        [ctx.tenant_id, credentialId, revokedAt],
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

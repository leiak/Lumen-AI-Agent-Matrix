/**
 * 入向凭证反查的 PostgreSQL 实现。
 *
 * **这是全平台唯一一处"没有租户上下文也要读业务表"的地方**，
 * 因此它的实现必须精确地贴合 DDL 里那条**只对 SELECT 生效**的 RLS 例外策略
 * （`p_agent_credentials_inbound_lookup`）。
 *
 * ## 为什么这不是"跨租户查询"
 *
 * 例外策略的条件是 `key_lookup = current_setting('app.key_lookup', true)`。
 * `key_lookup` 是**出示的那把 key 本身**的 HMAC-SHA256(pepper, key)——
 * 拿不到 key，就构造不出匹配的 `key_lookup`，就命中不了任何行。
 * 换句话说，**可见性由"持有什么"决定，而不是由"想查什么"决定**。
 *
 * ## 三条必须同时成立的纪律
 *
 * ① **不设 `app.tenant_id`**：认证阶段租户未知；设了反而会让租户策略
 *    （`tenant_id = current_setting('app.tenant_id', true)`）参与判定，
 *    而那时我们还没有值可设。
 * ② **只设 `app.key_lookup`**：且用 `set_config(..., true)`（事务内局部作用域），
 *    事务结束自动失效，连接归还连接池时不残留。
 * ③ **只 SELECT**：例外策略是 `FOR SELECT`，写操作（INSERT/UPDATE/DELETE）
 *    仍然走租户策略，没有 `app.tenant_id` 时一条都写不进去。
 *
 * ## 为什么查得到"已吊销"的行
 *
 * auth-security §3 要求 `details.reason ∈ {not_found, revoked, expired, malformed}`
 * 四种原因可区分。如果 SQL 里就过滤掉 `status <> 'active'`，
 * "已吊销"和"不存在"就都变成了 `not_found`，原因码永远说不清楚。
 * 所以这里**只按 `key_lookup` 定位**，状态判定交给调用方——
 * 而调用方必须在 argon2id 校验通过之后才允许把状态差异暴露出去。
 */

import { createHmac } from "node:crypto";
import type { Pool } from "pg";
import { withTenantTransaction } from "@agentvisor/db";

import type {
  InboundCredentialRecord,
  InboundCredentialStore,
} from "../../application/auth/inbound-credential.store";

/** 数据库行的原始形状（`expires_at` 由 pg 驱动转成 `Date`）。 */
interface CredentialRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly agent_id: string | null;
  readonly type: string;
  readonly scope: string;
  readonly status: string;
  readonly key_hash: string;
  readonly key_lookup: string;
  readonly key_prefix: string;
  readonly expires_at: Date | null;
}

export class PostgresInboundCredentialStore implements InboundCredentialStore {
  constructor(
    private readonly pool: Pool,
    /** pepper（≥32 字节）。丢失 pepper = 所有已签发的入向凭证全部作废。 */
    private readonly pepper: string,
  ) {}

  async findByPresentedKey(plaintext: string): Promise<InboundCredentialRecord | null> {
    const keyLookup = createHmac("sha256", this.pepper).update(plaintext, "utf8").digest("hex");

    return withTenantTransaction(this.pool, { tenantId: null }, async (client) => {
      // 注意：这里**不设** app.tenant_id（见文件头纪律 ①）。
      await client.query("SELECT set_config('app.key_lookup', $1, true)", [keyLookup]);

      const result = await client.query<CredentialRow>(
        `SELECT id,
                tenant_id,
                agent_id,
                type,
                scope,
                status,
                key_hash,
                key_lookup,
                key_prefix,
                expires_at
           FROM agent_credentials_inbound
          WHERE key_lookup = $1
          LIMIT 1`,
        [keyLookup],
      );

      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return {
        id: row.id,
        tenant_id: row.tenant_id,
        agent_id: row.agent_id ?? undefined,
        type: row.type as InboundCredentialRecord["type"],
        scope: row.scope as InboundCredentialRecord["scope"],
        status: row.status as InboundCredentialRecord["status"],
        key_hash: row.key_hash,
        key_lookup: row.key_lookup,
        key_prefix: row.key_prefix,
        expires_at: row.expires_at === null ? undefined : row.expires_at.toISOString(),
      };
    });
  }
}

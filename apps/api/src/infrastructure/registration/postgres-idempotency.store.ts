/**
 * `Idempotency-Key` 幂等记录的 PostgreSQL 实现（C-72）。
 *
 * ## 并发语义
 *
 * 落点表 `idempotency_records` 的唯一键是 `(tenant_id, project_id, idempotency_key)`。
 * 两个请求带同一个 key 同时到达时，可能**都**在 `find()` 里查不到记录，
 * 于是都进入注册流程。此时由 `save()` 收口：
 *
 *   - `INSERT ... ON CONFLICT DO NOTHING RETURNING id`：**首个写入者胜出**，
 *     后写者不覆盖任何字段；
 *   - 后写者发现没插入成功后，**立刻**回读已存在的记录并比对 `request_hash`：
 *     不同 → 抛 `10010 IDEMPOTENCY_KEY_CONFLICT`；相同 → 视为同请求的并发副本，静默忽略。
 *
 * 为什么是"首个写入者胜出"而不是"后写者覆盖"：若允许覆盖，
 * `request_hash` 与 `response_data` 就可能来自**两个不同的请求**——
 * 记录说"这是 A 的请求"，存的却是 B 的响应，之后重放 A 会拿到 B 的结果。
 * 宁可让后到的并发副本拿到一次 10010，也不能产生这种"张冠李戴"的记录。
 *
 * ## 安全约束
 *
 * `response_data` **永远不含**凭证明文——调用方在写入前已剔除。
 * 这里再加一道保险：写入前删掉所有疑似敏感键。
 */

import type { Pool } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import { ERROR_CODES, PlatformError, newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  IdempotencyRecord,
  IdempotencyStore,
} from "../../application/registration/idempotency.store";

/** 写入 `response_data` 前再兜一次底：这些键一律不落库。 */
const FORBIDDEN_RESPONSE_KEYS = [
  "key",
  "plaintext",
  "secret",
  "token",
  "password",
  "credential",
] as const;

/** 剔除响应数据里的疑似敏感键。 */
function stripSensitive(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_RESPONSE_KEYS.some((candidate) => lower.includes(candidate))) {
      continue;
    }
    out[key] = stripValue(item);
  }
  return out;
}

/**
 * 递归清洗嵌套值。
 *
 * 只清顶层是不够的——`{credential: {key: "ak_..."}}` 这种嵌套结构
 * 里的明文照样会落库（JSONB 是原样存嵌套结构的）。
 * 与审计详情脱敏（`sanitizeAuditDetail`）保持同一条纪律：**嵌套一并处理**。
 */
function stripValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripValue(item));
  }
  if (value !== null && typeof value === "object") {
    return stripSensitive(value as Record<string, unknown>);
  }
  return value;
}

export class PostgresIdempotencyStore implements IdempotencyStore {
  constructor(private readonly pool: Pool) {}

  /** 按 `(tenant_id, project_id, idempotency_key)` 查记录。 */
  async find(ctx: RequestContext, idempotencyKey: string): Promise<IdempotencyRecord | null> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, async (client) => {
      const result = await client.query<{
        idempotency_key: string;
        request_hash: string;
        response_status: number;
        response_data: Record<string, unknown> | null;
        expires_at: Date;
      }>(
        `SELECT idempotency_key,
                request_hash,
                response_status,
                response_data,
                expires_at
           FROM idempotency_records
          WHERE tenant_id = $1
            AND project_id = $2
            AND idempotency_key = $3
          LIMIT 1`,
        [ctx.tenant_id, ctx.project_id, idempotencyKey],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return {
        idempotency_key: row.idempotency_key,
        request_hash: row.request_hash,
        response_status: row.response_status,
        response_data: row.response_data,
        expires_at: row.expires_at.toISOString(),
      };
    });
  }

  /** 保存首次响应；并发冲突时按"首个写入者胜出"处理。 */
  async save(
    ctx: RequestContext,
    input: {
      readonly idempotency_key: string;
      readonly request_hash: string;
      readonly response_status: number;
      readonly response_data: Record<string, unknown> | null;
      readonly expires_at: string;
    },
  ): Promise<void> {
    await withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, async (client) => {
      const responseData =
        input.response_data === null ? null : stripSensitive(input.response_data);

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO idempotency_records
           (id, tenant_id, project_id, idempotency_key, request_hash,
            response_status, response_data, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz)
         ON CONFLICT (tenant_id, project_id, idempotency_key) DO NOTHING
         RETURNING id`,
        [
          newId("idempotency"),
          ctx.tenant_id,
          ctx.project_id,
          input.idempotency_key,
          input.request_hash,
          input.response_status,
          responseData === null ? null : JSON.stringify(responseData),
          input.expires_at,
        ],
      );
      if (inserted.rows.length > 0) {
        return;
      }

      // 没插进去 = 这个 key 已经被别人占用了。回读比对请求摘要。
      const existing = await client.query<{ request_hash: string }>(
        `SELECT request_hash
           FROM idempotency_records
          WHERE tenant_id = $1
            AND project_id = $2
            AND idempotency_key = $3
          LIMIT 1`,
        [ctx.tenant_id, ctx.project_id, input.idempotency_key],
      );
      const row = existing.rows[0];
      if (row !== undefined && row.request_hash !== input.request_hash) {
        throw new PlatformError(ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT, "幂等键冲突", {
          idempotency_key: input.idempotency_key,
        });
      }
      // 同摘要 = 同一请求的并发副本，忽略即可。
    });
  }
}

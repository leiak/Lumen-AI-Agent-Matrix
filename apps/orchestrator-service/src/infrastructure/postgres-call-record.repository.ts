/**
 * 编排调用记录（`call_records`）的 PostgreSQL 实现。
 *
 * **强制约束**（与注册、调用链路一致）：
 *   ① 每条 SQL 都显式带 `tenant_id` 条件（ES-56）；
 *   ② 显式列清单（ES-54：禁止 `SELECT *`，插入同理）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行；
 *   ④ **不写请求 / 响应全文**（容量爆炸）——只写体积与结构化摘要。
 *
 * ## `tenant_id` 取自 `ctx`，不取自入参
 *
 * 租户边界以 `ctx` 为准（C-10）：入参里的租户 id 是不可信输入。
 * 两者不一致时以 `ctx` 落库——写错租户比写错一行更严重。
 *
 * ## 可空列落 `NULL`，不落字符串
 *
 * `undefined` → `NULL`（不是 `'undefined'` 字符串）——`NULL` 与"值为空字符串"
 * 在统计口径上必须可区分。
 */

import type { Pool } from "pg";
import { TenantRepository } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  OrchestrationCallRecordEntry,
  OrchestrationCallRecordRepository,
} from "../application/call-record.repository";

/** `call_records` 的显式列清单（ES-54）。 */
const CALL_RECORD_COLUMNS = `tenant_id, id, trace_id, request_id, project_id, environment_id,
                              deployment_id, agent_id, version_id, capability, caller_id,
                              call_kind, result, biz_code, http_status, duration_ms,
                              hit_weight, input_size, output_size, error_message,
                              started_at, finished_at, meta`;

export class PostgresOrchestrationCallRecordRepository
  extends TenantRepository
  implements OrchestrationCallRecordRepository
{
  constructor(pool: Pool) {
    super(pool);
  }

  async insert(ctx: RequestContext, entry: OrchestrationCallRecordEntry): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `INSERT INTO call_records (${CALL_RECORD_COLUMNS})
         VALUES ($1, $2, $3, $4, $5, $6,
                 $7, $8, $9, $10, $11,
                 $12, $13, $14, $15, $16,
                 $17, $18, $19, $20,
                 $21, $22, $23)`,
        [
          ctx.tenant_id,
          entry.call_id,
          entry.trace_id,
          entry.request_id,
          entry.project_id,
          entry.environment_id,
          entry.deployment_id,
          entry.agent_id,
          entry.version_id,
          entry.capability,
          entry.caller_id ?? null,
          entry.call_kind,
          entry.result,
          entry.biz_code ?? null,
          entry.http_status ?? null,
          entry.duration_ms ?? null,
          entry.hit_weight ?? null,
          entry.input_size ?? null,
          entry.output_size ?? null,
          entry.error_message ?? null,
          entry.started_at,
          entry.finished_at ?? null,
          JSON.stringify(entry.meta),
        ],
      );
    });
  }
}

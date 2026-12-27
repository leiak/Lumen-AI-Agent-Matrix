/**
 * 调用记录（`call_records`）的 PostgreSQL 实现。
 *
 * **强制约束**（与注册链路一致）：
 *   ① 每条 SQL 都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行；
 *   ④ **不写请求 / 响应全文**（容量爆炸）——只写体积与结构化摘要。
 *
 * ## `tenant_id` 取自 `ctx`，不取自入参
 *
 * `CallRecordEntry` 里也有 `tenant_id`，但**租户边界以 `ctx` 为准**（C-10）：
 * 入参里的租户 id 是不可信输入。两者不一致时以 `ctx` 落库——
 * 写错租户比写错一行更严重。
 *
 * ## 可空列落 `NULL`，不落字符串
 *
 * `undefined` → `NULL`（不是 `'undefined'` 字符串）。`NULL` 与"值为空字符串"
 * 在统计口径上必须可区分。
 *
 * ## 读侧也守 ES-56 / ES-54
 *
 * 列表与链路查询**同样**显式带 `tenant_id` + `project_id` 条件、显式列清单——
 * 写侧守纪律不代表读侧可以省：读侧漏掉租户条件就是**跨租户数据泄露**，
 * 比写错一行严重得多。
 */

import type { Pool } from "pg";
import { TenantRepository, appendPageParams, toIsoString } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";
import { toAuditActorType } from "@agentvisor/tenancy";
import { newId } from "@agentvisor/protocol";

import type {
  CallAuditEvent,
  CallRecordEntry,
  CallRecordFilters,
  CallRecordPage,
  CallRecordRepository,
  CallTraceScope,
  CallTraceScopeResolver,
} from "../application/call-record.repository";

/** `call_records` 的显式列清单（ES-54：禁止 `SELECT *`，插入同理）。 */
const CALL_RECORD_COLUMNS = `tenant_id, id, trace_id, request_id, project_id, environment_id,
                              deployment_id, agent_id, version_id, capability, caller_id,
                              call_kind, result, biz_code, http_status, duration_ms,
                              hit_weight, input_size, output_size, error_message,
                              started_at, finished_at, meta`;

/** 读侧的显式列清单（带表别名，与写入侧同一组列）。 */
const CALL_RECORD_SELECT_COLUMNS = `cr.id, cr.tenant_id, cr.trace_id, cr.request_id, cr.project_id,
                                     cr.environment_id, cr.deployment_id, cr.agent_id, cr.version_id,
                                     cr.capability, cr.caller_id, cr.call_kind, cr.result,
                                     cr.biz_code, cr.http_status, cr.duration_ms, cr.hit_weight,
                                     cr.input_size, cr.output_size, cr.error_message,
                                     cr.started_at, cr.finished_at, cr.meta`;

/** 一行 `call_records` 的数据库形状。 */
interface CallRecordRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly trace_id: string;
  readonly request_id: string;
  readonly project_id: string;
  readonly environment_id: string;
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly version_id: string;
  readonly capability: string;
  readonly caller_id: string | null;
  readonly call_kind: string;
  readonly result: string;
  readonly biz_code: number | null;
  readonly http_status: number | null;
  readonly duration_ms: number | null;
  readonly hit_weight: number | null;
  readonly input_size: number | null;
  readonly output_size: number | null;
  readonly error_message: string | null;
  readonly started_at: Date | string;
  readonly finished_at: Date | string | null;
  readonly meta: Record<string, unknown> | null;
}

export class PostgresCallRecordRepository extends TenantRepository implements CallRecordRepository {
  constructor(pool: Pool) {
    super(pool);
  }

  async insert(
    ctx: RequestContext,
    entry: CallRecordEntry,
    audits: readonly CallAuditEvent[],
  ): Promise<void> {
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

      // 审计与调用记录**同事务**（A-03）：审计写失败 → 整笔回滚。
      for (const audit of audits) {
        await client.query(
          `INSERT INTO audit_events
             (id, tenant_id, project_id, actor_id, actor_type, action,
              resource_type, resource_id, trace_id, detail)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
          [
            newId("audit"),
            ctx.tenant_id,
            ctx.project_id,
            ctx.subject,
            toAuditActorType(ctx.principal_type),
            audit.action,
            audit.resource_type,
            audit.resource_id,
            ctx.trace_id,
            JSON.stringify(pickCallAuditDetail(audit.detail)),
          ],
        );
      }
    });
  }

  async list(
    ctx: RequestContext,
    filters: CallRecordFilters,
    page: number,
    pageSize: number,
  ): Promise<CallRecordPage> {
    return this.tenantQuery(ctx, async (client) => {
      const params: unknown[] = [ctx.tenant_id, ctx.project_id];
      const conditions: string[] = [];

      /** 追加一个过滤参数并返回它的占位符。 */
      const push = (value: unknown): string => {
        params.push(value);
        return `$${params.length}`;
      };

      if (filters.agent_id !== undefined) {
        conditions.push(`AND cr.agent_id = ${push(filters.agent_id)}`);
      }
      if (filters.capability !== undefined) {
        conditions.push(`AND cr.capability = ${push(filters.capability)}`);
      }
      if (filters.result !== undefined) {
        conditions.push(`AND cr.result = ${push(filters.result)}`);
      }
      if (filters.call_kind !== undefined) {
        conditions.push(`AND cr.call_kind = ${push(filters.call_kind)}`);
      }
      // 数据范围过滤（RP-06 / C-45）：漏掉它就是越权读别人的流水。
      if (filters.caller_id !== undefined) {
        conditions.push(`AND cr.caller_id = ${push(filters.caller_id)}`);
      }
      if (filters.range_start !== undefined) {
        conditions.push(`AND cr.started_at >= ${push(filters.range_start)}`);
      }
      if (filters.range_end !== undefined) {
        conditions.push(`AND cr.started_at <= ${push(filters.range_end)}`);
      }

      const where = conditions.join(" ");
      const { limit: limitPlaceholder, offset: offsetPlaceholder } = appendPageParams(params, {
        page,
        pageSize,
      });

      const rows = await client.query<CallRecordRow>(
        `SELECT ${CALL_RECORD_SELECT_COLUMNS}
           FROM call_records cr
          WHERE cr.tenant_id = $1
            AND cr.project_id = $2
            ${where}
          ORDER BY cr.started_at DESC, cr.id DESC
          LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
        params,
      );

      const count = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM call_records cr
          WHERE cr.tenant_id = $1
            AND cr.project_id = $2
            ${where}`,
        params.slice(0, params.length - 2),
      );

      return {
        items: rows.rows.map(toCallRecordEntry),
        total: Number(count.rows[0]?.total ?? "0"),
      };
    });
  }

  async listByTraceId(ctx: RequestContext, traceId: string): Promise<readonly CallRecordEntry[]> {
    return this.tenantQuery(ctx, async (client) => {
      const rows = await client.query<CallRecordRow>(
        `SELECT ${CALL_RECORD_SELECT_COLUMNS}
           FROM call_records cr
          WHERE cr.tenant_id = $1
            AND cr.trace_id = $2
          ORDER BY cr.started_at ASC, cr.id ASC`,
        [ctx.tenant_id, traceId],
      );
      return rows.rows.map(toCallRecordEntry);
    });
  }
}

/**
 * 调用链归属反查（C 类路径的 `project_id` 反查，AI-02）。
 *
 * 单独一个类而不是并进仓储：反查是**读路径**的一环，被接口层的鉴权链路
 * 直接使用，不需要写能力。
 */
export class PostgresCallTraceScopeResolver
  extends TenantRepository
  implements CallTraceScopeResolver
{
  constructor(pool: Pool) {
    super(pool);
  }

  async resolveScope(ctx: RequestContext, traceId: string): Promise<CallTraceScope | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string; project_id: string; tenant_id: string }>(
        `SELECT cr.id, cr.project_id, cr.tenant_id
           FROM call_records cr
          WHERE cr.tenant_id = $1
            AND cr.trace_id = $2
          LIMIT 1`,
        [ctx.tenant_id, traceId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return { trace_id: traceId, project_id: row.project_id, tenant_id: row.tenant_id };
    });
  }
}

/**
 * A-15 允许的调用审计 detail 键（**闭集**）。
 *
 * 只写元信息，不写输入输出正文——输入正文可能含合同全文、患者信息、
 * 业务机密；写进 `audit_events` 就等于复制了一份不受保留期之外管控的副本。
 */
const CALL_AUDIT_DETAIL_KEYS: readonly string[] = [
  "call_kind",
  "result",
  "duration_ms",
  "biz_code",
];

/**
 * 按 A-15 的白名单裁剪调用审计详情。
 *
 * 这是**结构性**的保证：白名单之外的键根本进不了 `detail`，
 * 不依赖调用方"记得别写敏感内容"。
 */
function pickCallAuditDetail(detail: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of CALL_AUDIT_DETAIL_KEYS) {
    const value = detail[key];
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

/** 把一行 `call_records` 映射成领域记录。 */
function toCallRecordEntry(row: CallRecordRow): CallRecordEntry {
  return {
    call_id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    environment_id: row.environment_id,
    deployment_id: row.deployment_id,
    agent_id: row.agent_id,
    version_id: row.version_id,
    capability: row.capability,
    caller_id: row.caller_id ?? undefined,
    call_kind: row.call_kind as CallRecordEntry["call_kind"],
    result: row.result as CallRecordEntry["result"],
    biz_code: row.biz_code ?? undefined,
    http_status: row.http_status ?? undefined,
    duration_ms: row.duration_ms ?? undefined,
    hit_weight: row.hit_weight ?? undefined,
    input_size: row.input_size ?? undefined,
    output_size: row.output_size ?? undefined,
    error_message: row.error_message ?? undefined,
    trace_id: row.trace_id,
    request_id: row.request_id,
    started_at: toIsoString(row.started_at),
    finished_at: row.finished_at === null ? undefined : toIsoString(row.finished_at),
    meta: row.meta ?? {},
  };
}

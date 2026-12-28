/**
 * 实时事件的 PostgreSQL 实现。
 *
 * **强制约束**（与配置链路一致）：
 *   ① 每个查询都显式带 `tenant_id` 条件（ES-56，跨表 JOIN 的**两侧**都带）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行。
 *
 * ## 数据源就是 `event_outbox`
 *
 * 平台**没有**独立的"事件表"——所有业务事件（`config.updated` / `alert.triggered` …）
 * 与智能体上报的事件都落在 `event_outbox` 里（ADR-0010 决策 1：事件与业务写
 * 同事务落库）。事件流读的就是这张表，所以"平台产生的"与"智能体上报的"
 * 走的是**同一条**投递链路、同一套语义。
 *
 * ## 项目范围是**两支**的
 *
 *   - `project_id = :pid` —— 平台业务事件（项目作用域的写入）；
 *   - `project_id IS NULL` 且聚合根是**部署在本项目的智能体** —— 智能体上报的事件。
 *
 * 第二支是必须的：上报走的是 **B 类路径**（`POST /v1/agents/{agent_id}/events`），
 * 路径里没有 `project_id`，`ctx.project_id` 恒为空串（AI-24），于是事件落库时
 * `project_id` 是 `NULL`。但事件**属于**某个项目——凡是部署了该智能体的项目，
 * 都应该看到这条事件。所以判定靠 `agent_deployments` 的**归属反查**。
 *
 * ## 幂等命中时**不写第二条审计行**
 *
 * `INSERT … ON CONFLICT (dedupe_key) DO NOTHING` 冲突即幂等成功（A-28）。
 * 此时读回既有行并原样回报它的 `event_id` / `occurred_at`——客户端据此判断
 * "我上报的是不是同一件事"，而审计行**只有一条**。
 */

import type { Pool, PoolClient } from "pg";
import { TenantRepository, toIsoString } from "@agentvisor/db";
import { newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { sanitizeAuditDetail } from "../../application/audit/audit-sink";
import type {
  AgentEventWrite,
  AgentEventWriteResult,
  EventCursor,
  EventRepository,
  ProjectEventQuery,
} from "../../application/events/event.repository";
import { REALTIME_EVENT_TYPES } from "../../domain/events/realtime-event";
import type { RealtimeEventType, StoredRealtimeEvent } from "../../domain/events/realtime-event";
import { toStoredActorType } from "../audit/postgres-audit-sink";

/** `event_outbox` 的显式列清单（ES-54）。 */
const EVENT_COLUMNS = `id, event_type, aggregate_type, aggregate_id, payload, created_at`;

/** `event_outbox` 的一行。 */
interface EventDbRow {
  readonly id: string;
  readonly event_type: string;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly payload: unknown;
  readonly created_at: Date | string;
}

/** 审计写入所需的一行（补 `event_id` 后的详情）。 */
interface AuditDbRow {
  readonly id: string;
  readonly created_at: Date | string;
  readonly payload: unknown;
}

export class PostgresEventRepository extends TenantRepository implements EventRepository {
  constructor(pool: Pool) {
    super(pool);
  }

  /**
   * 写入一条事件，并在**同一事务**里写审计行（A-03）。
   *
   * 幂等命中（同一 `dedupe_key` 已在发件箱里）时**不写审计行**（A-28）。
   */
  async appendAgentEvent(
    ctx: RequestContext,
    write: AgentEventWrite,
    audit: {
      readonly action: string;
      readonly resource_type: string;
      readonly resource_id: string | undefined;
      readonly detail?: Record<string, unknown>;
    },
  ): Promise<AgentEventWriteResult> {
    return this.tenantQuery(ctx, async (client) => {
      const inserted = await client.query<AuditDbRow>(
        `INSERT INTO event_outbox
           (id, tenant_id, project_id, event_type, aggregate_type, aggregate_id,
            payload, dedupe_key, status, attempts, next_retry_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, 'pending', 0, now())
         ON CONFLICT (dedupe_key) DO NOTHING
         RETURNING id, created_at, payload`,
        [
          newId("event"),
          ctx.tenant_id,
          // B 类路径没有项目上下文 → `project_id` 为 `NULL`（AI-24）。
          ctx.project_id.length === 0 ? null : ctx.project_id,
          write.event_type,
          write.aggregate_type,
          write.aggregate_id,
          JSON.stringify(write.payload),
          write.dedupe_key,
        ],
      );

      const row = inserted.rows[0];
      if (row === undefined) {
        // 幂等命中：读回既有行，原样回报它的 id 与发生时刻。
        const existing = await client.query<AuditDbRow>(
          `SELECT id, created_at, payload
             FROM event_outbox
            WHERE tenant_id = $1
              AND dedupe_key = $2
            LIMIT 1`,
          [ctx.tenant_id, write.dedupe_key],
        );
        const found = existing.rows[0];
        if (found === undefined) {
          // 唯一约束命中却读不回来：要么被 RLS 挡住（跨租户撞键），
          // 要么这一行在**另一个事务**里被并发删了。两种都不是"幂等成功"，
          // 所以这里必须**响亮地失败**，而不是假装成功。
          throw new Error("发件箱唯一键冲突但读不回既有事件（幂等路径失效）");
        }
        return {
          event_id: found.id,
          created_at: toIsoString(found.created_at),
          occurred_at: readOccurredAt(found.payload, found.created_at),
          duplicate: true,
        };
      }

      await this.writeAudit(client, ctx, audit, row.id);

      return {
        event_id: row.id,
        created_at: toIsoString(row.created_at),
        occurred_at: write.occurred_at,
        duplicate: false,
      };
    });
  }

  /**
   * 按 `(created_at, id)` 升序取回项目范围内的事件。
   *
   * **下界**二选一（不会同时出现）：
   *   - `after`（游标）：`(created_at, id) > (:created_at, :id)`——行式比较，
   *     保证同一时刻插入的多条事件也不会漏；
   *   - `since`（水位线）：`created_at >= :since`——只在新连接上用。
   *
   * **上界**永远是 `LIMIT`（批量），下一轮用最后一条当游标继续。
   */
  async listProjectEvents(
    ctx: RequestContext,
    query: ProjectEventQuery,
  ): Promise<readonly StoredRealtimeEvent[]> {
    const types = query.event_types ?? REALTIME_EVENT_TYPES;
    const after = query.after;
    const since = query.since;

    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<EventDbRow>(
        `WITH project_agents AS (
           SELECT d.agent_id
             FROM agent_deployments d
            WHERE d.tenant_id = $1
              AND d.project_id = $2
              AND d.status <> 'deleted'
         )
         SELECT ${EVENT_COLUMNS}
           FROM event_outbox e
          WHERE e.tenant_id = $1
            AND e.event_type = ANY($6::text[])
            AND (
                  e.project_id = $2
                  OR (
                     e.project_id IS NULL
                     AND e.aggregate_type = 'agent'
                     AND e.aggregate_id IN (SELECT agent_id FROM project_agents)
                   )
                )
            AND (
                  ($3::timestamptz IS NULL AND $5::timestamptz IS NULL)
                  OR ($3::timestamptz IS NOT NULL
                      AND (e.created_at, e.id) > ($3::timestamptz, $4::text))
                  OR ($5::timestamptz IS NOT NULL AND e.created_at >= $5::timestamptz)
                )
          ORDER BY e.created_at, e.id
          LIMIT $7`,
        [
          ctx.tenant_id,
          query.project_id,
          after?.created_at ?? null,
          after?.event_id ?? null,
          since ?? null,
          [...types],
          query.limit,
        ],
      );
      return result.rows.map(toStoredEvent);
    });
  }

  /**
   * 查一个游标位置。
   *
   * 判定条件与 `listProjectEvents` 的**项目范围**完全一致——
   * 否则会出现"游标校验通过、翻页却读不到那一行"的错位。
   */
  async findEventCursor(
    ctx: RequestContext,
    projectId: string,
    eventId: string,
  ): Promise<EventCursor | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ id: string; created_at: Date | string }>(
        `WITH project_agents AS (
           SELECT d.agent_id
             FROM agent_deployments d
            WHERE d.tenant_id = $1
              AND d.project_id = $2
              AND d.status <> 'deleted'
         )
         SELECT e.id, e.created_at
           FROM event_outbox e
          WHERE e.tenant_id = $1
            AND e.id = $3
            AND (
                  e.project_id = $2
                  OR (
                     e.project_id IS NULL
                     AND e.aggregate_type = 'agent'
                     AND e.aggregate_id IN (SELECT agent_id FROM project_agents)
                   )
                )
          LIMIT 1`,
        [ctx.tenant_id, projectId, eventId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return { event_id: row.id, created_at: toIsoString(row.created_at) };
    });
  }

  /**
   * 取**数据库**的当前时刻。
   *
   * 新连接的水位线必须用数据库时钟：事件行的 `created_at` 也是数据库写的，
   * 两边时钟不一致会让水位线落在"未来"（丢事件）或"过去"（把历史灌进来）。
   */
  async currentTimestamp(ctx: RequestContext): Promise<string> {
    void ctx;
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ ts: Date | string }>(`SELECT now()::timestamptz AS ts`);
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("取数据库当前时刻失败：查询没有返回任何行");
      }
      return toIsoString(row.ts);
    });
  }

  /** 写审计行（**脱敏后**再落库，ADR-0006 §29 / ES-61）。 */
  private async writeAudit(
    client: PoolClient,
    ctx: RequestContext,
    audit: {
      readonly action: string;
      readonly resource_type: string;
      readonly resource_id: string | undefined;
      readonly detail?: Record<string, unknown>;
    },
    eventId: string,
  ): Promise<void> {
    const detail = sanitizeAuditDetail({ ...(audit.detail ?? {}), event_id: eventId });
    await client.query(
      `INSERT INTO audit_events
         (id, tenant_id, project_id, actor_id, actor_type, action,
          resource_type, resource_id, trace_id, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
      [
        newId("audit"),
        ctx.tenant_id,
        ctx.project_id.length === 0 ? null : ctx.project_id,
        ctx.subject,
        toStoredActorType(ctx.principal_type),
        audit.action,
        audit.resource_type,
        audit.resource_id ?? null,
        ctx.trace_id,
        JSON.stringify(detail),
      ],
    );
  }
}

/** 行 → 存储形态的事件。 */
function toStoredEvent(row: EventDbRow): StoredRealtimeEvent {
  const payload = asRecord(row.payload);
  return {
    event_id: row.id,
    event_type: row.event_type as RealtimeEventType,
    occurred_at: readOccurredAt(row.payload, row.created_at),
    trace_id: readTraceId(payload),
    aggregate_type: row.aggregate_type,
    aggregate_id: row.aggregate_id,
    payload,
    created_at: toIsoString(row.created_at),
  };
}

/** 从载荷里读事件**发生**时刻；读不到就退回**入库**时刻。 */
function readOccurredAt(payload: unknown, fallback: Date | string): string {
  const record = asRecord(payload);
  const occurredAt = record["occurred_at"];
  if (typeof occurredAt === "string" && occurredAt.length > 0) {
    return occurredAt;
  }
  return toIsoString(fallback);
}

/** 从载荷里读链路 id；平台自身产生的事件一定有，智能体上报的可为空。 */
function readTraceId(payload: Record<string, unknown>): string | undefined {
  const traceId = payload["trace_id"];
  return typeof traceId === "string" && traceId.length > 0 ? traceId : undefined;
}

/** 把数据库返回的 JSONB 归一成对象（不是对象时给空对象，而不是 `null`）。 */
function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

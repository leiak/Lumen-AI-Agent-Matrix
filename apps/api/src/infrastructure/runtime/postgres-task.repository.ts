/**
 * 异步任务（`tasks`）的 PostgreSQL 实现。
 *
 * **强制约束**（与注册链路一致）：
 *   ① 每条 SQL 都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行。
 *
 * ## 状态迁移必须带乐观锁
 *
 * `transition` 的 `WHERE` 里带 `status = ANY($3)`：只有"当前状态仍是我读到的那
 * 一个"时才写入。没有它，取消与自然完成会互相覆盖（契约要求终态不可转出）。
 *
 * 补丁是**部分更新**：`SET` 子句只包含补丁里出现过的列，因此"只想改 `progress`"
 * 不会把 `result` 抹成 `NULL`。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  TaskRecord,
  TaskRepository,
  TaskScope,
  TaskScopeResolver,
  TaskTransitionPatch,
} from "../../application/runtime/task.repository";

/** `tasks` 的显式列清单（ES-54）。 */
const TASK_COLUMNS = `tenant_id, id, call_id, project_id, deployment_id, agent_id,
                      version_id, capability, caller_id, trace_id, request_id,
                      request_payload, status, progress, result, error_code,
                      error_message, cancel_failed, created_at, updated_at, finished_at`;

/** `tasks` 的行形状。 */
interface TaskRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly call_id: string | null;
  readonly project_id: string;
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly version_id: string;
  readonly capability: string;
  readonly caller_id: string;
  readonly status: string;
  readonly progress: number;
  readonly result: Record<string, unknown> | null;
  readonly error_code: number | null;
  readonly error_message: string | null;
  readonly cancel_failed: boolean;
  readonly trace_id: string;
  readonly request_id: string;
  readonly request_payload: Record<string, unknown> | null;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
  readonly finished_at: Date | string | null;
}

export class PostgresTaskRepository implements TaskRepository {
  constructor(private readonly pool: Pool) {}

  async create(ctx: RequestContext, task: TaskRecord): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `INSERT INTO tasks (${TASK_COLUMNS})
         VALUES ($1, $2, $3, $4, $5, $6,
                 $7, $8, $9, $10, $11,
                 $12, $13, $14, $15, $16,
                 $17, $18, $19, $20, $21)`,
        [
          ctx.tenant_id,
          task.task_id,
          task.call_id ?? null,
          task.project_id,
          task.deployment_id,
          task.agent_id,
          task.version_id,
          task.capability,
          task.caller_id,
          task.trace_id,
          task.request_id,
          JSON.stringify(task.request_payload),
          task.status,
          task.progress,
          task.result === null ? null : JSON.stringify(task.result),
          task.error_code ?? null,
          task.error_message ?? null,
          task.cancel_failed,
          task.created_at,
          task.updated_at,
          task.finished_at ?? null,
        ],
      );
    });
  }

  async findById(ctx: RequestContext, taskId: string): Promise<TaskRecord | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<TaskRow>(
        `SELECT id, tenant_id, call_id, project_id, deployment_id, agent_id,
                version_id, capability, caller_id, status, progress, result,
                error_code, error_message, cancel_failed, trace_id, request_id,
                request_payload, created_at, updated_at, finished_at
           FROM tasks
          WHERE tenant_id = $1
            AND id = $2
          LIMIT 1`,
        [ctx.tenant_id, taskId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return toTaskRecord(row);
    });
  }

  async listPending(
    ctx: RequestContext,
    options: { readonly limit: number },
  ): Promise<TaskRecord[]> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<TaskRow>(
        `SELECT id, tenant_id, call_id, project_id, deployment_id, agent_id,
                version_id, capability, caller_id, status, progress, result,
                error_code, error_message, cancel_failed, trace_id, request_id,
                request_payload, created_at, updated_at, finished_at
           FROM tasks
          WHERE tenant_id = $1
            AND status = 'pending'
          ORDER BY created_at ASC
          LIMIT $2`,
        [ctx.tenant_id, options.limit],
      );
      return result.rows.map((row) => toTaskRecord(row));
    });
  }

  async transition(
    ctx: RequestContext,
    taskId: string,
    from: readonly string[],
    patch: TaskTransitionPatch,
  ): Promise<boolean> {
    const sets: string[] = [];
    const params: unknown[] = [ctx.tenant_id, taskId, [...from]];

    const push = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    if (patch.status !== undefined) {
      sets.push(`status = ${push(patch.status)}`);
    }
    if (patch.progress !== undefined) {
      sets.push(`progress = ${push(patch.progress)}`);
    }
    if (patch.result !== undefined) {
      sets.push(`result = ${push(JSON.stringify(patch.result))}::jsonb`);
    }
    if (patch.error_code !== undefined) {
      sets.push(`error_code = ${push(patch.error_code)}`);
    }
    if (patch.error_message !== undefined) {
      sets.push(`error_message = ${push(patch.error_message)}`);
    }
    if (patch.cancel_failed !== undefined) {
      sets.push(`cancel_failed = ${push(patch.cancel_failed)}`);
    }
    if (patch.call_id !== undefined) {
      sets.push(`call_id = ${push(patch.call_id)}`);
    }
    if (patch.updated_at !== undefined) {
      sets.push(`updated_at = ${push(patch.updated_at)}`);
    }
    if (patch.finished_at !== undefined) {
      sets.push(`finished_at = ${push(patch.finished_at)}`);
    }

    if (sets.length === 0) {
      // 没有要改的列：不发 SQL（避免一次无意义的写）。
      return true;
    }

    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query(
        `UPDATE tasks
            SET ${sets.join(", ")}
          WHERE tenant_id = $1
            AND id = $2
            AND status = ANY($3::text[])`,
        params,
      );
      // 影响 0 行 = 期望态在"读"与"写"之间被别人改过（乐观锁未命中）。
      return result.rowCount === 1;
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

/**
 * 任务归属反查（C 类路径的 `project_id` 反查，AI-02）。
 *
 * 单独一个类而不是并进仓储：反查是**读路径**的一环，被接口层的权限中间件
 * 直接使用，不需要写能力。
 */
export class PostgresTaskScopeResolver implements TaskScopeResolver {
  constructor(private readonly pool: Pool) {}

  async resolveScope(ctx: RequestContext, taskId: string): Promise<TaskScope | null> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, async (client) => {
      const result = await client.query<{ id: string; project_id: string; tenant_id: string }>(
        `SELECT id, project_id, tenant_id
           FROM tasks
          WHERE tenant_id = $1
            AND id = $2
          LIMIT 1`,
        [ctx.tenant_id, taskId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return { task_id: row.id, project_id: row.project_id, tenant_id: row.tenant_id };
    });
  }
}

/** 把一行任务映射成领域记录。 */
function toTaskRecord(row: TaskRow): TaskRecord {
  return {
    task_id: row.id,
    tenant_id: row.tenant_id,
    call_id: row.call_id ?? undefined,
    project_id: row.project_id,
    deployment_id: row.deployment_id,
    agent_id: row.agent_id,
    version_id: row.version_id,
    capability: row.capability,
    caller_id: row.caller_id,
    status: row.status as TaskRecord["status"],
    progress: row.progress,
    result: row.result ?? null,
    error_code: row.error_code ?? undefined,
    error_message: row.error_message ?? undefined,
    cancel_failed: row.cancel_failed,
    trace_id: row.trace_id,
    request_id: row.request_id,
    request_payload: row.request_payload ?? {},
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
    finished_at: row.finished_at === null ? undefined : toIso(row.finished_at),
  };
}

/** 把 `TIMESTAMPTZ` 归一成 ISO 字符串。 */
function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

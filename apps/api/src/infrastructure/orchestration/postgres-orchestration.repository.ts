/**
 * 编排（`orchestrations`）与执行态镜像（`orchestration_executions`）的 PostgreSQL 实现。
 *
 * **强制约束**（与注册、告警链路一致）：
 *   ① 每条 SQL 都显式带 `tenant_id` 条件（ES-56）；
 *   ② 禁止 `SELECT *`（ES-54）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行。
 *
 * ## 唯一键冲突为什么翻译成 `10005 CONFLICT` 而不是 `50004 DB_ERROR`
 *
 * `orchestrations` 的唯一键是 `(tenant_id, project_id, environment_id, name, version)`
 * ——"同名同版本同环境"只能有一条。冲突是**调用方能理解、能改**的事
 * （换个版本号），不是数据库故障。PostgreSQL 的 `23505` 因此被翻译成
 * `10005`（HTTP 409），而不是让它冒泡成 `50004`（HTTP 500）。
 *
 * ## `insertExecution` 为什么是 upsert
 *
 * 提交执行时 api 先落镜像行；worker（另一个进程）随后回写节点态。
 * 两边的写入**可能撞上**：worker 结束得极快时，它的状态回写可能先于
 * api 的建行到达。因此建行走 `ON CONFLICT DO NOTHING` 语义的 upsert——
 * **先到者胜出**，后到者不覆盖已有的执行事实。
 */

import type { Pool } from "pg";
import { TenantRepository, appendPageParams, toIsoOrUndefined, toIsoString } from "@agentvisor/db";
import { ERROR_CODES, PlatformError, newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";
import type { OrchestrationDocument } from "@agentvisor/orchestration";

import type {
  OrchestrationEntry,
  OrchestrationExecutionEntry,
  OrchestrationExecutionInsert,
  OrchestrationExecutionPage,
  OrchestrationInsert,
  OrchestrationPage,
  OrchestrationRepository,
  OrchestrationTemporalBinding,
  OrchestrationUpdate,
} from "../../application/orchestration/orchestration.repository";
import type {
  OrchestrationExecutionStatus,
  OrchestrationStatus,
} from "../../domain/orchestration/orchestration";

/** `orchestrations` 的显式列清单（ES-54：禁止 `SELECT *`）。 */
const ORCHESTRATION_COLUMNS = `id, tenant_id, project_id, environment_id, name, version, dsl,
                                status, temporal_workflow_id, temporal_run_id,
                                last_execution_id, last_execution_status,
                                created_by, created_at, updated_at`;

/** `orchestration_executions` 的显式列清单（ES-54）。 */
const EXECUTION_COLUMNS = `id, tenant_id, project_id, orchestration_id, temporal_run_id, status,
                           trace_id, inputs, outputs, error_code, error_message, node_states,
                           started_at, finished_at`;

/** 一行 `orchestrations` 的数据库形状。 */
interface OrchestrationRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  readonly environment_id: string;
  readonly name: string;
  readonly version: string;
  readonly dsl: unknown;
  readonly status: string;
  readonly temporal_workflow_id: string | null;
  readonly temporal_run_id: string | null;
  readonly last_execution_id: string | null;
  readonly last_execution_status: string | null;
  readonly created_by: string;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

/** 一行 `orchestration_executions` 的数据库形状。 */
interface ExecutionRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly project_id: string;
  readonly orchestration_id: string;
  readonly temporal_run_id: string;
  readonly status: string;
  readonly trace_id: string | null;
  readonly inputs: unknown;
  readonly outputs: unknown;
  readonly error_code: number | null;
  readonly error_message: string | null;
  readonly node_states: unknown;
  readonly started_at: Date | string;
  readonly finished_at: Date | string | null;
}

/** 把一行 `orchestrations` 映射成领域记录。 */
function toEntry(row: OrchestrationRow): OrchestrationEntry {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    environment_id: row.environment_id,
    name: row.name,
    version: row.version,
    dsl: row.dsl as OrchestrationDocument,
    status: row.status as OrchestrationStatus,
    temporal_workflow_id: row.temporal_workflow_id ?? undefined,
    temporal_run_id: row.temporal_run_id ?? undefined,
    last_execution_id: row.last_execution_id ?? undefined,
    last_execution_status: (row.last_execution_status ?? undefined) as
      OrchestrationExecutionStatus | undefined,
    created_by: row.created_by,
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  };
}

/** 把一行 `orchestration_executions` 映射成领域记录。 */
function toExecutionEntry(row: ExecutionRow): OrchestrationExecutionEntry {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    orchestration_id: row.orchestration_id,
    temporal_run_id: row.temporal_run_id,
    status: row.status as OrchestrationExecutionStatus,
    trace_id: row.trace_id ?? undefined,
    inputs: (row.inputs ?? {}) as Record<string, unknown>,
    outputs: (row.outputs ?? undefined) as Record<string, unknown> | undefined,
    error_code: row.error_code ?? undefined,
    error_message: row.error_message ?? undefined,
    node_states: (row.node_states ?? []) as OrchestrationExecutionEntry["node_states"],
    started_at: toIsoString(row.started_at),
    finished_at: toIsoOrUndefined(row.finished_at),
  };
}

/** PostgreSQL 的唯一键冲突 SQLSTATE。 */
const UNIQUE_VIOLATION = "23505";

/** 判断一个错误是不是唯一键冲突。 */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION
  );
}

export class PostgresOrchestrationRepository
  extends TenantRepository
  implements OrchestrationRepository
{
  constructor(pool: Pool) {
    super(pool);
  }

  async list(ctx: RequestContext, page: number, pageSize: number): Promise<OrchestrationPage> {
    return this.tenantQuery(ctx, async (client) => {
      const params: unknown[] = [ctx.tenant_id, ctx.project_id];
      const { limit: limitPlaceholder, offset: offsetPlaceholder } = appendPageParams(params, {
        page,
        pageSize,
      });

      const rows = await client.query<OrchestrationRow>(
        `SELECT ${ORCHESTRATION_COLUMNS}
           FROM orchestrations
          WHERE tenant_id = $1
            AND project_id = $2
          ORDER BY created_at DESC, id DESC
          LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
        params,
      );

      const count = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM orchestrations
          WHERE tenant_id = $1
            AND project_id = $2`,
        [ctx.tenant_id, ctx.project_id],
      );

      return {
        items: rows.rows.map(toEntry),
        total: Number(count.rows[0]?.total ?? "0"),
      };
    });
  }

  async find(ctx: RequestContext, orchestrationId: string): Promise<OrchestrationEntry | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<OrchestrationRow>(
        `SELECT ${ORCHESTRATION_COLUMNS}
           FROM orchestrations
          WHERE tenant_id = $1
            AND project_id = $2
            AND id = $3
          LIMIT 1`,
        [ctx.tenant_id, ctx.project_id, orchestrationId],
      );
      const row = result.rows[0];
      return row === undefined ? null : toEntry(row);
    });
  }

  async insert(ctx: RequestContext, input: OrchestrationInsert): Promise<OrchestrationEntry> {
    return this.tenantQuery(ctx, async (client) => {
      const id = this.nextOrchestrationId();
      try {
        const result = await client.query<OrchestrationRow>(
          `INSERT INTO orchestrations
                (id, tenant_id, project_id, environment_id, name, version, dsl, status, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', $8)
        RETURNING ${ORCHESTRATION_COLUMNS}`,
          [
            id,
            ctx.tenant_id,
            ctx.project_id,
            input.environment_id,
            input.name,
            input.version,
            JSON.stringify(input.dsl),
            input.created_by,
          ],
        );
        const row = result.rows[0];
        if (row === undefined) {
          throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "创建编排后未能读到刚写入的行");
        }
        return toEntry(row);
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new PlatformError(ERROR_CODES.CONFLICT, "同名同版本的编排已存在（环境相同）", {
            name: input.name,
            version: input.version,
            environment_id: input.environment_id,
          });
        }
        throw error;
      }
    });
  }

  async update(
    ctx: RequestContext,
    orchestrationId: string,
    input: OrchestrationUpdate,
  ): Promise<OrchestrationEntry | null> {
    return this.tenantQuery(ctx, async (client) => {
      try {
        const result = await client.query<OrchestrationRow>(
          `UPDATE orchestrations
              SET name = $4,
                  version = $5,
                  updated_at = now()
            WHERE tenant_id = $1
              AND project_id = $2
              AND id = $3
        RETURNING ${ORCHESTRATION_COLUMNS}`,
          [ctx.tenant_id, ctx.project_id, orchestrationId, input.name, input.version],
        );
        const row = result.rows[0];
        return row === undefined ? null : toEntry(row);
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new PlatformError(ERROR_CODES.CONFLICT, "同名同版本的编排已存在（环境相同）", {
            name: input.name,
            version: input.version,
          });
        }
        throw error;
      }
    });
  }

  async listExecutions(
    ctx: RequestContext,
    orchestrationId: string,
    page: number,
    pageSize: number,
  ): Promise<OrchestrationExecutionPage> {
    return this.tenantQuery(ctx, async (client) => {
      const params: unknown[] = [ctx.tenant_id, ctx.project_id, orchestrationId];
      const { limit: limitPlaceholder, offset: offsetPlaceholder } = appendPageParams(params, {
        page,
        pageSize,
      });

      const rows = await client.query<ExecutionRow>(
        `SELECT ${EXECUTION_COLUMNS}
           FROM orchestration_executions
          WHERE tenant_id = $1
            AND project_id = $2
            AND orchestration_id = $3
          ORDER BY started_at DESC, id DESC
          LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
        params,
      );

      const count = await client.query<{ total: string }>(
        `SELECT count(*) AS total
           FROM orchestration_executions
          WHERE tenant_id = $1
            AND project_id = $2
            AND orchestration_id = $3`,
        [ctx.tenant_id, ctx.project_id, orchestrationId],
      );

      return {
        items: rows.rows.map(toExecutionEntry),
        total: Number(count.rows[0]?.total ?? "0"),
      };
    });
  }

  async insertExecution(
    ctx: RequestContext,
    input: OrchestrationExecutionInsert,
  ): Promise<OrchestrationExecutionEntry> {
    return this.tenantQuery(ctx, async (client) => {
      // `ON CONFLICT (id) DO UPDATE SET id = orchestration_executions.id` 是
      // **幂等建行**：冲突时不改任何业务列，但仍返回既有行。
      const result = await client.query<ExecutionRow>(
        `INSERT INTO orchestration_executions
              (id, tenant_id, project_id, orchestration_id, temporal_run_id, status,
               trace_id, inputs, node_states, started_at)
           VALUES ($1, $2, $3, $4, $5, 'running', $6, $7, '[]'::jsonb, $8)
        ON CONFLICT (id) DO UPDATE SET id = orchestration_executions.id
        RETURNING ${EXECUTION_COLUMNS}`,
        [
          input.id,
          ctx.tenant_id,
          ctx.project_id,
          input.orchestration_id,
          input.temporal_run_id,
          input.trace_id ?? null,
          JSON.stringify(input.inputs ?? {}),
          input.started_at,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "创建执行记录后未能读到刚写入的行");
      }
      return toExecutionEntry(row);
    });
  }

  async bindTemporalRun(
    ctx: RequestContext,
    orchestrationId: string,
    binding: OrchestrationTemporalBinding,
  ): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      await client.query(
        `UPDATE orchestrations
            SET temporal_workflow_id = $4,
                temporal_run_id = $5,
                last_execution_id = $6,
                last_execution_status = 'running',
                updated_at = now()
          WHERE tenant_id = $1
            AND project_id = $2
            AND id = $3`,
        [
          ctx.tenant_id,
          ctx.project_id,
          orchestrationId,
          binding.workflow_id,
          binding.run_id,
          binding.execution_id,
        ],
      );
    });
  }

  async findEnvironment(
    ctx: RequestContext,
    environmentId: string,
  ): Promise<{ readonly name: string; readonly project_id: string } | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<{ name: string; project_id: string }>(
        `SELECT name, project_id
           FROM environments
          WHERE tenant_id = $1
            AND id = $2
          LIMIT 1`,
        [ctx.tenant_id, environmentId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return { name: row.name, project_id: row.project_id };
    });
  }

  /**
   * 生成编排 id（`orc_` + 26 位 ULID）。
   *
   * 用 `@agentvisor/protocol` 的 `newId` 而不是数据库函数：
   * ULID 的**字母表**（去掉 I / L / O / U）与 DDL 的 CHECK 约束
   * `^orc_[0-9A-HJKMNP-TV-Z]{26}$` 必须逐字对应，而这套字母表在协议层
   * 已经定义好——在 SQL 里另写一套生成逻辑，等于把同一份规范抄两遍。
   */
  private nextOrchestrationId(): string {
    return newId("orchestration");
  }
}

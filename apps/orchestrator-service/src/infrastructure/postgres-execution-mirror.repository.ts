/**
 * 执行态镜像（`orchestration_executions`）的 PostgreSQL 实现。
 *
 * **强制约束**（与注册、调用链路一致）：
 *   ① 每条 SQL 都显式带 `tenant_id` + `project_id` 条件（ES-56）；
 *   ② 显式列清单（ES-54：禁止 `SELECT *`）；
 *   ③ 每个语句都在带 `set_config('app.tenant_id', …, true)` 的事务里执行。
 *
 * ## 回写只 UPDATE；建行走幂等 upsert
 *
 * 镜像行由 `apps/api` 在**提交时**建好（`run` 的响应里就要带 `execution_id`，
 * 编排契约 §8.2）；worker 随后回写。
 *
 * 回写时行不存在 ⇒ **静默跳过**，返回 `false`：这说明 api 的建行还没落库
 * （worker 结束得比提交还快）。worker 侧**另有一条**幂等建行路径
 * （`begin`，见下），因此"行还不存在"只影响**这一次**回写。
 *
 * ## `begin` 为什么**不覆盖**已有列
 *
 * 建行走 `ON CONFLICT (id) DO UPDATE SET id = orchestration_executions.id`
 * ——冲突时**什么都不改**。这让"api 先建"与"worker 先建"两种竞态顺序
 * 收敛到同一张行：两边写的 `temporal_run_id` / `trace_id` / `inputs`
 * 都来自同一份工作流入参，谁先谁后都不影响行内容。
 *
 * 子编排**只能**由 worker 建（没有 api 提交这一步）。
 *
 * ## `node_states` 是**全量覆盖**，不是追加
 *
 * `node_states` 是一个 JSONB 数组，元素按 `node_id` 唯一。
 * 追加会让同一个节点出现多条（控制台会看到历史轨迹而不是当前状态），
 * 所以每次回写都带**全量**节点态。
 *
 * ## 终态同时同步编排行
 *
 * `orchestrations.last_execution_status` 是控制台列表上"最近一次执行"的直接来源。
 * 只更新执行行会让编排行永远停在 `'running'`——所以终态回写时一并同步。
 */

import type { Pool } from "pg";
import { TenantRepository } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type {
  OrchestrationExecutionBegin,
  OrchestrationExecutionFinish,
  OrchestrationExecutionMirrorRepository,
  OrchestrationNodeStateView,
} from "../application/execution-mirror.repository";

export class PostgresOrchestrationExecutionMirrorRepository
  extends TenantRepository
  implements OrchestrationExecutionMirrorRepository
{
  constructor(pool: Pool) {
    super(pool);
  }

  async begin(ctx: RequestContext, input: OrchestrationExecutionBegin): Promise<void> {
    await this.tenantQuery(ctx, async (client) => {
      // 幂等建行：同一 `execution_id` 重复建行**不覆盖**已有事实
      // （先到者胜出），与 api 侧 `insertExecution` 的 upsert 语义一致。
      await client.query(
        `INSERT INTO orchestration_executions
              (id, tenant_id, project_id, orchestration_id, temporal_run_id, status,
               trace_id, inputs, node_states, started_at)
         VALUES ($1, $2, $3, $4, $5, 'running', $6, $7, '[]'::jsonb, $8)
        ON CONFLICT (id) DO UPDATE SET id = orchestration_executions.id`,
        [
          input.execution_id,
          ctx.tenant_id,
          ctx.project_id,
          input.orchestration_id,
          input.temporal_run_id,
          input.trace_id,
          JSON.stringify(input.inputs),
          input.started_at,
        ],
      );
    });
  }

  async writeNodeStates(
    ctx: RequestContext,
    executionId: string,
    states: readonly OrchestrationNodeStateView[],
  ): Promise<boolean> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query(
        `UPDATE orchestration_executions
            SET node_states = $4::jsonb
          WHERE tenant_id = $1
            AND project_id = $2
            AND id = $3`,
        [ctx.tenant_id, ctx.project_id, executionId, JSON.stringify(states)],
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  async finish(ctx: RequestContext, input: OrchestrationExecutionFinish): Promise<boolean> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query(
        `UPDATE orchestration_executions
            SET status = $4,
                outputs = $5::jsonb,
                error_code = $6,
                error_message = $7,
                node_states = $8::jsonb,
                finished_at = $9
          WHERE tenant_id = $1
            AND project_id = $2
            AND id = $3`,
        [
          ctx.tenant_id,
          ctx.project_id,
          input.execution_id,
          input.status,
          input.outputs === undefined ? null : JSON.stringify(input.outputs),
          input.error_code ?? null,
          input.error_message ?? null,
          JSON.stringify(input.node_states),
          input.finished_at,
        ],
      );
      const updated = (result.rowCount ?? 0) > 0;
      if (!updated) {
        return false;
      }
      await client.query(
        `UPDATE orchestrations
            SET last_execution_id = $4,
                last_execution_status = $5,
                updated_at = now()
          WHERE tenant_id = $1
            AND project_id = $2
            AND id = $3`,
        [ctx.tenant_id, ctx.project_id, input.orchestration_id, input.execution_id, input.status],
      );
      return true;
    });
  }
}

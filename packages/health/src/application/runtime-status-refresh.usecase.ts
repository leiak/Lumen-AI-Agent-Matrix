/**
 * 派生态 `runtime_status` 刷新用例。
 *
 * **契约依据**：`docs/domain/state-machines.md` §5（派生态合成表，唯一真源）、
 * `docs/contracts/health-heartbeat.md` §8.1（观测态映射）/ §8.2（多实例聚合）
 * / §8.3（缓存列最终一致）、`docs/conflict-ledger.md` 的 **C-91**。
 *
 * ## 它做什么
 *
 * 一句话：**把实例级的观测态，聚合成部署级的派生态**。
 *
 * ```text
 *   实例观测态  --聚合(最差值优先)-->  部署观测态  --合成(期望态优先)-->  runtime_status
 * ```
 *
 * 判定逻辑**全在纯函数**里（`domain/runtime-status.ts`），
 * 本用例只做三件事：取输入、调纯函数、**结论变了才写库**。
 *
 * ## 为什么"结论没变就不写库"
 *
 * 裁决器每 10 秒跑一轮。若每轮都 `UPDATE agent_deployments`，
 * 一个在线部署一天会被写 8640 次——写放大、binlog 膨胀、`updated_at` 全是噪声。
 * 这与裁决器写 `health_status` 的纪律完全一致（I-19 在观测态上的同构体现）。
 *
 * ## 它**不写审计**
 *
 * 审计记的是**人的动作**（`agent.offline` / `deployment.enable` …）。
 * 裁决器是机器，每 10 秒跑一次；写审计会把审计表变成心跳流水。
 * 这个约束落在**端口形状**上——本用例的依赖里**没有**审计端口。
 *
 * ## 租户边界
 *
 * 租户过滤在**仓储层**完成（每条 SQL 都带 `tenant_id`，R-05 + RLS 兜底）。
 * 本用例只负责把 `ctx` 原样传下去。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器、不含数据库驱动。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import { aggregateInstanceHealth, deriveRuntimeStatus } from "../domain/runtime-status";
import type { DeploymentRuntimeRepository } from "./deployment-runtime.repository";

/** 一轮派生态刷新的统计。 */
export interface RuntimeStatusRefreshSummary {
  /** 本轮参与派生的部署数。 */
  readonly deployments: number;
  /** 本轮**实际改写**了缓存值的部署数。 */
  readonly changed: number;
}

/** 派生态刷新器。 */
export class RefreshRuntimeStatusUseCase {
  constructor(private readonly deployments: DeploymentRuntimeRepository) {}

  /**
   * 刷新本租户全部部署的派生态缓存值。
   *
   * @param ctx 租户上下文（后台进程用 `principal_type = "internal"`）。
   */
  async refresh(ctx: RequestContext): Promise<RuntimeStatusRefreshSummary> {
    const records = await this.deployments.listWithInstanceHealth(ctx);

    let changed = 0;

    for (const record of records) {
      // 多实例聚合：最差值优先（心跳契约 §8.2）。
      const observed = aggregateInstanceHealth(record.instance_health_statuses);

      // 合成：期望态优先（状态机 §5）。
      const derived = deriveRuntimeStatus(record.expected_status, observed);

      // 结论没变 → 不写库（10s 一轮，不能每轮都 UPDATE 一遍）。
      if (derived === record.runtime_status) {
        continue;
      }

      await this.deployments.updateRuntimeStatus(ctx, record.deployment_id, derived);
      changed += 1;
    }

    return { deployments: records.length, changed };
  }
}

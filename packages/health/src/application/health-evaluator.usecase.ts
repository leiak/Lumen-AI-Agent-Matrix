/**
 * Health Evaluator 用例（**观测态的唯一写入口**，10s 周期）。
 *
 * **契约依据**：`docs/domain/state-machines.md` §3（观测态）§4.1（证据模型）
 * §4.3（裁决算法）§4.4（判定表）、`docs/contracts/health-heartbeat.md` §3（裁决器）
 * §4（判定表）§6（探测参数）、`docs/conflict-ledger.md` 的 **C-08**（单一裁决器）
 * / **C-84** / **C-88** / **C-89** / **C-90**、
 * `docs/engineering/testing/contract-testing.md` 规则 **CT-49**。
 *
 * ## 这个用例是干什么的
 *
 * 它**不含任何判定逻辑**：判定全在纯函数 `domain/health/health-evaluator.ts` 里，
 * 规则 0~5 的每一种组合都有对应的单元测试。本用例只做三件事：
 *
 * ① **取输入**——读实例（含期望态）+ 读该实例每种来源的最近一条证据；
 * ② **调纯函数**——把输入喂给 `evaluateHealth`，拿到观测态；
 * ③ **写输出**——**结论变了才写库**。
 *
 * ## 为什么"结论没变就不写库"
 *
 * 裁决器每 10s 跑一轮。若每轮都 `UPDATE agent_instances`，一个在线智能体一天会被写
 * 8640 次——写放大、binlog 膨胀、`updated_at` 全是噪声。
 * 所以只在**观测态真的变了**时写。这也是幂等语义（I-19）在观测态上的同构体现。
 *
 * ## 为什么它**不写审计**
 *
 * 审计记的是**人的动作**（`agent.offline` / `deployment.enable` …）。裁决器是机器，
 * 每 10s 跑一次；写审计会把审计表变成心跳流水。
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

import { evaluateHealth } from "../domain/health-evaluator";
import type { AgentInstanceRepository } from "./agent-instance.repository";
import type { HealthEvidenceRepository } from "./health-evidence.repository";

/**
 * 心跳超时窗口的兜底值（秒）。
 *
 * Manifest 里 `health.offline_timeout_sec` 是**必填**（R-01），正常实例一定会带值；
 * 这里是"读不到期望态参数"时的兜底，取 Manifest 示例里的 90 秒。
 */
export const DEFAULT_OFFLINE_TIMEOUT_SEC = 90;

/** 一轮裁决的统计。 */
export interface HealthEvaluatorSummary {
  /** 本轮参与裁决的实例数（不含期望态缺失的实例）。 */
  readonly evaluated: number;
  /** 本轮**实际改写**了观测态的实例数。 */
  readonly changed: number;
}

/** 观测态裁决器。 */
export class HealthEvaluatorUseCase {
  constructor(
    private readonly instances: AgentInstanceRepository,
    private readonly evidence: HealthEvidenceRepository,
  ) {}

  /**
   * 裁决本租户的全部待裁决实例。
   *
   * @param now 裁决时刻（注入时钟，便于测试与回放）；默认取平台当前时间。
   */
  async evaluateAll(ctx: RequestContext, now: Date = new Date()): Promise<HealthEvaluatorSummary> {
    const candidates = await this.instances.listEvaluableInstances(ctx);

    let evaluated = 0;
    let changed = 0;

    for (const instance of candidates) {
      // 期望态缺失 → 不参与裁决（无从判断该不该冻结）。
      if (instance.deployment_status === null) {
        continue;
      }

      const snapshot = await this.evidence.findLatestPerSource(ctx, instance.instance_id);

      const verdict = evaluateHealth({
        expected_status: instance.deployment_status,
        manually_offlined: instance.manually_offlined,
        latest_heartbeat: snapshot.heartbeat,
        latest_status_report: snapshot.status_report,
        latest_probe: snapshot.probe,
        offline_timeout_sec: instance.offline_timeout_sec ?? DEFAULT_OFFLINE_TIMEOUT_SEC,
        now,
      });

      evaluated += 1;

      // 结论没变 → 不写库（10s 一轮，不能每轮都 UPDATE 一遍）。
      if (verdict === instance.health_status) {
        continue;
      }

      await this.instances.updateHealthStatus(ctx, instance.instance_id, verdict);
      changed += 1;
    }

    return { evaluated, changed };
  }
}

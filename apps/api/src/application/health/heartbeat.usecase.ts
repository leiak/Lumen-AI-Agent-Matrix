/**
 * 心跳接收用例（**只写证据**）。
 *
 * **契约依据**：`docs/contracts/health-heartbeat.md` §2（证据模型）§3（裁决器）、
 * `docs/domain/state-machines.md` §4.1 / §4.3、`docs/conflict-ledger.md` 的
 * **C-08**（三条健康路径只写证据不改状态）、**C-88**（心跳是存活基线）、
 * `docs/engineering/testing/contract-testing.md` 规则 **CT-49**。
 *
 * ## 本用例**不做**什么（这是它最重要的性质）
 *
 * ① **不改观测态**——`agent_instances.health_status` 只有 Health Evaluator 能写
 *    （CT-49 / I-9）。心跳来了不等于"健康"：心跳超时是由裁决器判的，不是心跳自己判的。
 * ② **不写审计**——心跳是**高频**路径（每 30s 一次），写审计会把审计表变成心跳流水；
 *    审计记录的是**人的动作**（`agent.offline` / `deployment.enable` …）。
 * ③ **不裁决**——裁决是纯函数（`domain/health/health-evaluator.ts`），
 *    由 10s 周期的 Health Evaluator 统一调用；这里把裁决逻辑复刻一遍就会产生第二个真源。
 *
 * ## 归属校验
 *
 * `agent_id` 一律以 **Agent Key 反查结果**为准（AS-07），请求路径里的那个只作参考；
 * `instance_id` 必须属于那个 agent，否则 `40009 AGENT_KEY_MISMATCH`（见 `instance-ownership.ts`）。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器、不含数据库驱动。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AgentInstanceRepository,
  HealthEvidenceRepository,
} from "@agentvisor/health/application";
import type { ObservedStatus } from "@agentvisor/health/domain";
import { buildEvidenceDetail, parseObservedAt } from "./evidence-detail";
import { requireOwnedInstance } from "./instance-ownership";

/** Manifest 未声明心跳周期时的兜底值（秒）。 */
export const DEFAULT_HEARTBEAT_INTERVAL_SEC = 30;

/** 心跳命令。 */
export interface HeartbeatCommand {
  /** 目标智能体（**以 Agent Key 反查结果为准**，不是路径里的那个）。 */
  readonly agent_id: string;
  /** 运行实例 id。 */
  readonly instance_id: string;
  /** 自报状态（**不含** `unknown`——没有信息就没有证据）。 */
  readonly status: ObservedStatus;
  /** 自报原因（可选，落 `detail.reason`）。 */
  readonly reason?: string;
  /** 自报指标（可选，落 `detail.metrics`）。 */
  readonly metrics?: Record<string, unknown>;
  /** 智能体侧产生时间（可选，ISO-8601；缺失时用平台侧时间）。 */
  readonly timestamp?: string;
}

/** 心跳应答。 */
export interface HeartbeatResult {
  readonly instance_id: string;
  /** 下一次心跳的间隔（秒）——由所属部署的 Manifest 决定。 */
  readonly next_heartbeat_in_sec: number;
  /** 平台侧时间，让智能体可以校正自己的时钟。 */
  readonly server_time: string;
}

/** 接收心跳并落一条证据。 */
export class RecordHeartbeatUseCase {
  constructor(
    private readonly instances: AgentInstanceRepository,
    private readonly evidence: HealthEvidenceRepository,
  ) {}

  async execute(command: HeartbeatCommand, ctx: RequestContext): Promise<HeartbeatResult> {
    const instance = await requireOwnedInstance(
      this.instances,
      ctx,
      command.agent_id,
      command.instance_id,
    );

    // 平台侧接收时间：新鲜度判定以它为准。
    const receivedAt = new Date();

    await this.evidence.insert(ctx, {
      agent_id: command.agent_id,
      instance_id: instance.instance_id,
      deployment_id: instance.deployment_id,
      source: "heartbeat",
      observed_status: command.status,
      observed_at: parseObservedAt(command.timestamp) ?? receivedAt,
      consecutive_fail: 0,
      detail: buildEvidenceDetail(command.reason, command.metrics),
    });

    // 刷新时间戳是**记录**行为，不是观测态变更——与 `health_status` 分列。
    await this.instances.touchHeartbeat(ctx, instance.instance_id, receivedAt);

    return {
      instance_id: instance.instance_id,
      next_heartbeat_in_sec: instance.heartbeat_interval_sec ?? DEFAULT_HEARTBEAT_INTERVAL_SEC,
      server_time: receivedAt.toISOString(),
    };
  }
}

/**
 * 状态上报接收用例（**只写证据**）。
 *
 * **契约依据**：`docs/contracts/health-heartbeat.md` §2.2 / §2.3（证据表与字段口径）、
 * `docs/domain/state-machines.md` §4.1 / §4.3（裁决器规则 2）、
 * `docs/conflict-ledger.md` 的 **C-08**、`docs/engineering/testing/contract-testing.md`
 * 规则 **CT-49**。
 *
 * ## 状态上报与心跳的差别只在**优先级**，不在**写法**
 *
 * 两者都只追加证据行，都不改观测态、都不写审计。差别是裁决优先级：
 * `status_report > heartbeat > probe`（规则 2 先于规则 3）。
 *
 * 优先级是**按平台侧接收时间**（`created_at`）比较的，不是按智能体自报时间——
 * 否则两个时钟不同的智能体会出现"先到的被后到的盖掉"这种反直觉结果。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器、不含数据库驱动。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type {
  AgentInstanceRepository,
  HealthEvidenceRepository,
} from "@agentvisor/health/application";
import type { ObservedStatus } from "@agentvisor/health/domain";
import { buildEvidenceDetail } from "./evidence-detail";
import { requireOwnedInstance } from "./instance-ownership";

/** 状态上报命令。 */
export interface StatusReportCommand {
  /** 目标智能体（**以 Agent Key 反查结果为准**）。 */
  readonly agent_id: string;
  /** 运行实例 id。 */
  readonly instance_id: string;
  /** 自报状态（**不含** `unknown`）。 */
  readonly status: ObservedStatus;
  /** 自报原因（可选，落 `detail.reason`）。 */
  readonly reason?: string;
}

/** 状态上报应答。 */
export interface StatusReportResult {
  readonly instance_id: string;
  /** 平台侧时间，让智能体可以校正自己的时钟。 */
  readonly server_time: string;
}

/** 接收状态上报并落一条证据。 */
export class RecordStatusReportUseCase {
  constructor(
    private readonly instances: AgentInstanceRepository,
    private readonly evidence: HealthEvidenceRepository,
  ) {}

  async execute(command: StatusReportCommand, ctx: RequestContext): Promise<StatusReportResult> {
    const instance = await requireOwnedInstance(
      this.instances,
      ctx,
      command.agent_id,
      command.instance_id,
    );

    const receivedAt = new Date();

    await this.evidence.insert(ctx, {
      agent_id: command.agent_id,
      instance_id: instance.instance_id,
      deployment_id: instance.deployment_id,
      source: "status_report",
      observed_status: command.status,
      observed_at: receivedAt,
      consecutive_fail: 0,
      detail: buildEvidenceDetail(command.reason, undefined),
    });

    await this.instances.touchStatusReport(ctx, instance.instance_id, receivedAt);

    return {
      instance_id: instance.instance_id,
      server_time: receivedAt.toISOString(),
    };
  }
}

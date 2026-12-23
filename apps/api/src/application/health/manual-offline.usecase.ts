/**
 * 人工下线 / 重新上线用例。
 *
 * **契约依据**：`docs/contracts/health-heartbeat.md` §2.5（人工下线标记）、
 * `docs/domain/state-machines.md` §3 / §4.3（规则 -1）、`docs/data/database-ddl.sql`
 * 的 `agent_instances.manually_offlined`、`docs/conflict-ledger.md` 的 **C-84**
 * （人工下线是**状态位**不是证据行）、`docs/platform/audit-events.md` §5 / §6
 * （`agent.offline` / `agent.online` 动作与 `reason` 详情）、
 * `docs/engineering/testing/contract-testing.md` 规则 **CT-50**。
 *
 * ## 为什么下线是**状态位**而不是证据行
 *
 * 证据是**时间序列**：下一条心跳就会盖掉它。而"运维把这个智能体下线了"这件事
 * 必须活得比证据久——否则心跳一到，人工下线就失效了。
 * 所以它落在 `agent_instances.manually_offlined` 这个**布尔状态位**上：
 *
 * - 证据路径（心跳 / 探测 / 状态上报）**碰不到**这个字段；
 * - 唯一能清除它的路径是"重新上线"（I-22）。
 *
 * ## 本用例**不做**什么
 *
 * ① **不写 `agent_health_evidence`**——所以它的依赖里**没有**证据仓储。
 *    这不是"忘了接线"，而是刻意的结构保证：想写证据就得先把端口传进来，
 *    而这里根本没有这个口子。
 * ② **不写观测态**（CT-49）——`health_status` 归 Health Evaluator 独占。
 *    下线之后实例的观测态要等裁决器跑一轮才会变成 `unreachable`，
 *    重新上线之后也**不会**立刻变健康（I-5：观测态只能由证据推出来）。
 * ③ **不改期望态**——期望态是 `agent_deployments.status`，人工下线是观测侧覆盖
 *    （audit-events §7 明确 `agent.offline` / `agent.online` 不改期望态）。
 *
 * ## 幂等
 *
 * 标记已经处于目标态时返回 `changed = false`，**不写库、不写审计**——
 * 与 `enableDeployment` / `disableDeployment` 的幂等语义一致（I-19）。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器、不含数据库驱动。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { AuditSink } from "../audit/audit-sink";
import type { AgentInstanceRepository } from "@agentvisor/health/application";

/** 人工下线 / 上线的命令。 */
export interface ManualVisibilityCommand {
  /** 目标智能体 id。 */
  readonly agent_id: string;
  /** 人工原因（可选，落审计 `detail.reason`）。 */
  readonly reason?: string;
}

/** 人工下线 / 上线的结果。 */
export interface ManualVisibilityResult {
  readonly agent_id: string;
  /** 目标态：true = 已下线，false = 已上线。 */
  readonly offline: boolean;
  /** true = 本次真的发生了标记变更；false = 幂等命中（标记未变）。 */
  readonly changed: boolean;
  /** 受该智能体标记影响的实例数（标记作用于名下**全部**实例）。 */
  readonly affected_instances: number;
}

/** 动作 → 审计动作名（审计动作枚举的唯一真源是 audit-events §5，不得临时拼接）。 */
const AUDIT_ACTION = {
  offline: "agent.offline",
  online: "agent.online",
} as const;

/** 人工下线 / 上线的共用实现。 */
async function runManualVisibility(
  action: keyof typeof AUDIT_ACTION,
  offline: boolean,
  instances: AgentInstanceRepository,
  audit: AuditSink,
  command: ManualVisibilityCommand,
  ctx: RequestContext,
): Promise<ManualVisibilityResult> {
  const records = await instances.findByAgent(ctx, command.agent_id);

  // 幂等命中：标记已处于目标态 → 不写库、不写审计。
  const pending = records.filter((record) => record.manually_offlined !== offline);
  if (pending.length === 0) {
    return {
      agent_id: command.agent_id,
      offline,
      changed: false,
      affected_instances: records.length,
    };
  }

  await instances.setManuallyOfflined(ctx, command.agent_id, offline);

  const detail: Record<string, unknown> = {};
  if (command.reason !== undefined && command.reason !== "") {
    detail.reason = command.reason;
  }

  await audit.record(ctx, {
    action: AUDIT_ACTION[action],
    resource_type: "agent",
    resource_id: command.agent_id,
    detail,
  });

  return {
    agent_id: command.agent_id,
    offline,
    changed: true,
    affected_instances: records.length,
  };
}

/** 人工下线：置位 `manually_offlined`。 */
export class ManualOfflineUseCase {
  constructor(
    private readonly instances: AgentInstanceRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: ManualVisibilityCommand,
    ctx: RequestContext,
  ): Promise<ManualVisibilityResult> {
    return runManualVisibility("offline", true, this.instances, this.audit, command, ctx);
  }
}

/** 重新上线：清除 `manually_offlined`（I-22 的唯一清除路径）。 */
export class ManualOnlineUseCase {
  constructor(
    private readonly instances: AgentInstanceRepository,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    command: ManualVisibilityCommand,
    ctx: RequestContext,
  ): Promise<ManualVisibilityResult> {
    return runManualVisibility("online", false, this.instances, this.audit, command, ctx);
  }
}

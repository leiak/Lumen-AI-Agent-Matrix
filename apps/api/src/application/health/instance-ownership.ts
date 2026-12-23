/**
 * 实例归属校验（心跳 / 状态上报两条路径共用）。
 *
 * **契约依据**：`docs/security/auth-security.md` 规则 **AS-07**（绝不信任路径 `agent_id`）、
 * `docs/contracts/health-heartbeat.md` §5、`docs/contracts/openapi.yaml`
 * 的 `heartbeat` / `reportStatus`（403 = `Forbidden`）。
 *
 * ## 为什么"实例不存在"和"实例不属于你"是同一个错
 *
 * 两者都抛 `40009 AGENT_KEY_MISMATCH`（HTTP 403）。分开报（404 vs 403）会给接入方一个
 * **实例存在性探测器**：拿到别人的 `instance_id` 试一发，能区分"不存在"与"存在但不是你的"。
 * 统一成"你不能对这个实例说话"，既不泄露信息，也不给智能体留下"换个 id 就能写别人状态"的路径。
 *
 * 校验的是**归属**，不是**路径**：请求里的 `agent_id` 一律以 Agent Key 反查结果为准，
 * 请求体里的 `instance_id` 必须属于那个 agent。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AgentInstanceRecord, AgentInstanceRepository } from "@agentvisor/health/application";

/**
 * 取实例并校验它属于该 agent；不满足时抛 `40009`。
 *
 * @param agentId 以 Agent Key 反查得到的 `agent_id`（**不是**路径里的那个）。
 */
export async function requireOwnedInstance(
  instances: AgentInstanceRepository,
  ctx: RequestContext,
  agentId: string,
  instanceId: string,
): Promise<AgentInstanceRecord> {
  const instance = await instances.findByInstance(ctx, instanceId);

  if (instance === null || instance.agent_id !== agentId) {
    throw new PlatformError(ERROR_CODES.AGENT_KEY_MISMATCH, "实例不存在或不属于当前主体", {
      agent_id: agentId,
    });
  }

  return instance;
}

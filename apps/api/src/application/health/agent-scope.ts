/**
 * 智能体主体与路径 `agent_id` 的一致性校验。
 *
 * 契约依据：`docs/security/auth-security.md` §2.1（Agent Key 定位原则）、
 * `docs/contracts/openapi.yaml` 的 `heartbeat` / `reportStatus` 描述、
 * `docs/conflict-ledger.md` 的 **C-93**。
 *
 * ## 为什么要单独一个函数
 *
 * AS-07 规定：**服务端以 Agent Key 反查出的 `agent_id` 为准**，路径里的那个只作一致性校验。
 * 这条规则要在**两个**端点（心跳 / 状态上报）上成立——把它写进控制器会重复两遍，
 * 写进 Guard 又会让 Guard 承担"路径参数语义"的知识。
 * 所以它收敛成一个应用层函数：两个端点都调它，行为一致。
 *
 * ## 为什么不区分"实例不存在"与"不属于你"
 *
 * C-93：如果这两种情况报不同的错误码，攻击者就能用错误码**探测实例是否存在**——
 * 于是"实例存在性"变成一个无需持有凭据就能问的接口。
 * 所以本文件只回答"这把 key 能不能替这个 agent 说话"，不回答"这个 agent 有没有实例"。
 * 实例归属由 `instance-ownership.ts` 统一按**同一个** `40009` 处理。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import type { AuthenticatedPrincipal } from "../auth/principal";

/**
 * 断言凭证主体与路径 `agent_id` 一致。
 *
 * 不一致 → `40009 AGENT_KEY_MISMATCH`（HTTP 403）。
 */
export function assertAgentScope(principal: AuthenticatedPrincipal, pathAgentId: string): void {
  // `principal.agent_id` 对非 agent 主体是 `undefined`——那种主体根本不该走到这里
  // （端点用 `@AllowPrincipalTypes("agent")` 挡住了），但仍然按"不一致"处理（fail-closed）。
  if (principal.agent_id !== pathAgentId) {
    throw new PlatformError(
      ERROR_CODES.AGENT_KEY_MISMATCH,
      "Agent Key 与路径中的 agent_id 不一致",
      {
        agent_id: pathAgentId,
      },
    );
  }
}

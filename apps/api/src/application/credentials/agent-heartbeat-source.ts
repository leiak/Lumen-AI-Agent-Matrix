/**
 * 智能体心跳间隔的**读取端口**。
 *
 * 契约依据：`docs/contracts/agent-manifest.md`（`health.heartbeat_interval_sec`）、
 * `docs/security/auth-security.md` §8（轮换与双活窗口）、规则 AS-21。
 *
 * ## 为什么需要它
 *
 * 入向轮换的双活窗口长度 = `AUTH_CREDENTIAL_GRACE_MULTIPLIER` × `heartbeat_interval_sec`。
 * 倍数是**平台配置**，心跳间隔是**智能体事实**（写在 Manifest 的 `health` 段里），
 * 两者来源不同，所以心跳间隔必须从数据层取，而不是用例里写死。
 *
 * ## 取不到怎么办
 *
 * 返回 `null` 表示"该智能体没有活跃版本"——没有正在运行的心跳，
 * 也就没什么需要保护的窗口。此时窗口长度为 `0`，旧凭证**立即失效**。
 *
 * 这是 fail-closed 方向：宁可旧凭证早死，也不给一个"状态不明"的智能体留活路。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 心跳间隔来源端口。 */
export interface AgentHeartbeatSource {
  /**
   * 取该智能体**当前活跃版本**声明的心跳间隔（秒）。
   *
   * @returns 心跳间隔（秒）；`null` = 没有活跃版本（或 Manifest 里没有这个字段）。
   */
  resolveHeartbeatIntervalSec(ctx: RequestContext, agentId: string): Promise<number | null>;
}

/**
 * 心跳间隔来源（PostgreSQL 实现）。
 *
 * 契约依据：`docs/contracts/agent-manifest.md`（`health.heartbeat_interval_sec`）、
 * `docs/data/database-ddl.sql` 的 `agents.latest_active_version_id` 与
 * `agent_versions.manifest`（唯一真源，C-49）、规则 AS-21。
 *
 * ## 为什么取的是"当前活跃版本"
 *
 * 智能体可以有多个版本，每个版本的 Manifest 可以声明不同的心跳间隔。
 * 双活窗口要保护的是**正在跑的那个版本**的心跳，所以走
 * `agents.latest_active_version_id` → `agent_versions.manifest`。
 *
 * ## 取不到 / 取坏了怎么办
 *
 * 一律返回 `null`：调用方据此把双活窗口退化为 `0`（旧凭证立即失效）。
 * 这是 fail-closed 方向——宁可旧凭证早死，也不给一个"状态不明"的智能体留活路。
 */

import type { Pool, PoolClient } from "pg";
import { withTenantTransaction } from "@agentvisor/db";
import type { RequestContext } from "@agentvisor/tenancy";

import type { AgentHeartbeatSource } from "../../application/credentials/agent-heartbeat-source";

/** `manifest -> 'health' ->> 'heartbeat_interval_sec'` 的文本值。 */
interface HeartbeatRow {
  readonly heartbeat_interval_sec: string | null;
}

/**
 * 把文本值解析成心跳间隔（秒）。
 *
 * Manifest 里的值是 JSON 数字，`->>` 取出来是字符串。
 * 解析不出来（不是整数 / ≤ 0）→ `null`，**不抛错**——
 * 一个坏字段不应该让凭证轮换整体失败。
 */
function parseInterval(value: string | null): number | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

export class PostgresAgentHeartbeatSource implements AgentHeartbeatSource {
  constructor(private readonly pool: Pool) {}

  async resolveHeartbeatIntervalSec(ctx: RequestContext, agentId: string): Promise<number | null> {
    return this.tenantQuery(ctx, async (client) => {
      const result = await client.query<HeartbeatRow>(
        `SELECT av.manifest -> 'health' ->> 'heartbeat_interval_sec' AS heartbeat_interval_sec
           FROM agents a
           JOIN agent_versions av ON av.id = a.latest_active_version_id
          WHERE a.tenant_id = $1
            AND av.tenant_id = $1
            AND a.id = $2
          LIMIT 1`,
        [ctx.tenant_id, agentId],
      );
      const row = result.rows[0];
      return row === undefined ? null : parseInterval(row.heartbeat_interval_sec);
    });
  }

  // ------------------------------------------------------------------ 内部

  /** 在带租户上下文的事务里执行一段逻辑。 */
  private tenantQuery<T>(ctx: RequestContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTenantTransaction(this.pool, { tenantId: ctx.tenant_id }, fn);
  }
}

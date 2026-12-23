/**
 * 幂等记录端口（C-72）。
 *
 * 幂等有两套**互相正交**的机制，不要混为一谈：
 *   ① `manifest_hash` 幂等（C-16）——由 `agent_versions` 的唯一键 `(agent_id, version)`
 *      与内容比对裁决，**不需要**本端口；
 *   ② `Idempotency-Key` 幂等——客户端自定义键，语义是"同 key + 同 body 返回首次结果"，
 *      需要一张表保存 `key → 请求摘要 → 首次结果`，落点就是 `idempotency_records`。
 *
 * 同 key + 不同 body → `10010`（AI-11 / TC-IDEM-KEY-1）。
 *
 * **安全约束**：`response_data` 里**永远不含**凭证明文——明文只下发一次，
 * 幂等重放也不重复下发（C-72 / TC-CRED-LEAK-1）。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 一条幂等记录。 */
export interface IdempotencyRecord {
  readonly idempotency_key: string;
  /** SHA-256(canonical_json(请求体))。 */
  readonly request_hash: string;
  /** 首次响应的 HTTP 状态码。 */
  readonly response_status: number;
  /** 首次响应的 `data`（**已剔除凭证明文**）。 */
  readonly response_data: Record<string, unknown> | null;
  readonly expires_at: string;
}

/** 幂等记录的读写端口。 */
export interface IdempotencyStore {
  /** 按 `(tenant_id, project_id, idempotency_key)` 查记录。 */
  find(ctx: RequestContext, idempotencyKey: string): Promise<IdempotencyRecord | null>;

  /**
   * 保存首次响应。
   *
   * 唯一键冲突（同 key 并发写入）时**不覆盖已存在的记录**——首个写入者胜出。
   * 后写者若发现请求摘要与已存在记录不同，必须抛 `10010`；
   * 摘要相同则视为同一请求的并发副本，静默忽略。
   *
   * 为什么不让后写者覆盖：`request_hash` 与 `response_data` 必须来自**同一个请求**，
   * 否则会出现"记录说这是 A 的请求、存的却是 B 的响应"，重放 A 会拿到 B 的结果。
   */
  save(
    ctx: RequestContext,
    input: {
      readonly idempotency_key: string;
      readonly request_hash: string;
      readonly response_status: number;
      readonly response_data: Record<string, unknown> | null;
      readonly expires_at: string;
    },
  ): Promise<void>;
}

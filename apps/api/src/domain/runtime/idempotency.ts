/**
 * 幂等键判定（领域内核）。
 *
 * **契约依据**：
 *   - `docs/contracts/api-index.md` 规则 AI-06（只有 `registerAgent` 与 `invokeAgent`
 *     接受 `Idempotency-Key`，其余端点**忽略**该头且不报错）；
 *   - AI-07（键长 ≤ 128，超出 → `10001 INVALID_PARAM`）；
 *   - AI-08（同 key + 同 body → 返回首次结果，含首次的状态码）；
 *   - AI-09（同 key + 不同 body → `10010 IDEMPOTENCY_KEY_CONFLICT`，**不执行**第二次）；
 *   - AI-10（幂等窗口 24 小时）；
 *   - AI-11（`registerAgent` / `createAgentVersion` 的幂等由 `manifest_hash` 裁决，
 *     与 `Idempotency-Key` **正交**——本模块只管 `Idempotency-Key` 这一路）。
 *
 * 本文件是**纯 TypeScript**：不引 NestJS、不引数据库驱动（ES-10）。
 *
 * ## 与既有端口的关系
 *
 * `application/registration/idempotency.store.ts` 已经定义了幂等记录的**持久化端口**。
 * 本模块只做**判定**，它读写的记录形状与该端口**逐字段对齐**
 * （`idempotency_key` / `request_hash` / `response_status` / `response_data` /
 * `expires_at`），因此仓储层取回的记录可以直接喂进来，无需二次转换——
 * 两边形状不一致时，"写入时的摘要"和"比较时的摘要"迟早对不上。
 */

import { ERROR_CODES, PlatformError, idempotencyKeyConflict } from "@agentvisor/protocol";

import { computeContentHash } from "../registration/canonical-json";

/** 幂等键最大长度（AI-07）。 */
export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;

/** 幂等窗口：24 小时（AI-10）。 */
export const IDEMPOTENCY_WINDOW_MS = 86_400_000;

/** 接受 `Idempotency-Key` 的 operation（AI-06）。 */
export const IDEMPOTENCY_HONOURING_OPERATIONS = ["registerAgent", "invokeAgent"] as const;

/**
 * 幂等记录的快照。
 *
 * 字段与 `application/registration/idempotency.store.ts` 的 `IdempotencyRecord`
 * **逐字段一致**——端口层负责存取，本层只负责判定。
 */
export interface IdempotencySnapshot {
  readonly idempotency_key: string;
  /** SHA-256(canonical_json(请求体))。 */
  readonly request_hash: string;
  /** 首次响应的 HTTP 状态码（AI-08 要求连状态码一起重放）。 */
  readonly response_status: number;
  /** 首次响应的 `data`（**已剔除凭证明文**）。 */
  readonly response_data: Record<string, unknown> | null;
  /** 幂等窗口到期时刻（ISO 8601）；超过该时刻 key 失效（AI-10）。 */
  readonly expires_at: string;
}

/** 幂等判定结果。 */
export type IdempotencyDecision =
  | { readonly kind: "new" }
  | { readonly kind: "replay"; readonly snapshot: IdempotencySnapshot }
  | { readonly kind: "conflict" };

/** 该 operation 是否接受 `Idempotency-Key`（AI-06）。 */
export function honoursIdempotencyKey(operation: string): boolean {
  return (IDEMPOTENCY_HONOURING_OPERATIONS as readonly string[]).includes(operation);
}

/**
 * 校验幂等键长度（AI-07）。
 *
 * @throws PlatformError `10001 INVALID_PARAM`（HTTP 400）。
 */
export function assertIdempotencyKeyLength(key: string): void {
  if (key.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
    throw new PlatformError(
      ERROR_CODES.INVALID_PARAM,
      `幂等键长度超过 ${IDEMPOTENCY_KEY_MAX_LENGTH} 字符`,
      { idempotency_key_length: key.length, max_length: IDEMPOTENCY_KEY_MAX_LENGTH },
    );
  }
}

/**
 * 计算请求体摘要。
 *
 * 幂等比较的是**语义**上的请求体，不是字节序列——同一个请求体经 JSON 序列化后
 * 键序可能不同（不同序列化器、不同中间件），若直接对原始字节取哈希，
 * 语义相同的两次请求会被判成"不同 body"而误报 `10010`。
 *
 * 规范化规则复用 `domain/registration/canonical-json.ts` 的同一实现（C-16 的
 * `manifest_hash` 与这里的 `request_hash` 必须用**同一个**规范化函数，
 * 否则"写入的 hash"和"比较的 hash"会不一致）。
 */
export function computeRequestHash(body: unknown): string {
  return computeContentHash(body);
}

/**
 * 幂等窗口到期时刻（AI-10）。
 *
 * @param now 记录创建时刻。
 * @returns ISO 8601 字符串，落库到 `idempotency_records.expires_at`。
 */
export function idempotencyExpiresAt(now: Date): string {
  return new Date(now.getTime() + IDEMPOTENCY_WINDOW_MS).toISOString();
}

/**
 * 幂等判定。
 *
 * 判定顺序：
 * 1. operation 不认幂等键 → `new`（**忽略**该头，不校验长度、不报错）；
 * 2. 没带键 → `new`；
 * 3. 键长超限 → 抛 `10001`；
 * 4. 没有历史记录 → `new`；
 * 5. 记录已过幂等窗口 → `new`（key 失效，可被复用）；
 * 6. 摘要相同 → `replay`（重放首次结果，不重复执行副作用）；
 * 7. 摘要不同 → `conflict`（**不执行**第二次请求）。
 *
 * @throws PlatformError `10001 INVALID_PARAM`——键长超限。
 */
export function decideIdempotency(input: {
  readonly operation: string;
  readonly key?: string;
  readonly body: unknown;
  readonly snapshot?: IdempotencySnapshot;
  readonly now: Date;
}): IdempotencyDecision {
  if (!honoursIdempotencyKey(input.operation)) {
    return { kind: "new" };
  }

  const key = input.key;
  if (key === undefined || key.length === 0) {
    return { kind: "new" };
  }

  assertIdempotencyKeyLength(key);

  const snapshot = input.snapshot;
  if (snapshot === undefined) {
    return { kind: "new" };
  }

  const expiresAt = Date.parse(snapshot.expires_at);
  if (Number.isFinite(expiresAt) && input.now.getTime() >= expiresAt) {
    // AI-10：窗口后 key 失效，可被复用。
    return { kind: "new" };
  }

  if (snapshot.request_hash === computeRequestHash(input.body)) {
    return { kind: "replay", snapshot };
  }

  return { kind: "conflict" };
}

/**
 * 构造"幂等键冲突"错误（`10010 IDEMPOTENCY_KEY_CONFLICT`，HTTP 409）。
 *
 * `details` 只带 `idempotency_key`（真源规定的必填字段），不带请求体——请求体可能
 * 含敏感输入，不该进错误详情。
 */
export function idempotencyConflictError(key: string): PlatformError {
  return idempotencyKeyConflict(key);
}

/**
 * 异步任务状态机（领域内核）。
 *
 * **契约依据**：
 *   - `docs/domain/state-machines.md` §8 任务状态表与不变量 I-14 ~ I-17；
 *   - `docs/contracts/stream-async.md` §6.1 取消幂等性与 `30011` 触发条件；
 *   - `docs/contracts/stream-async.md` §7.1 / §7.2 任务 24 小时上限；
 *   - `docs/contracts/stream-async.md` §9.1 / §9.3 状态表与取消接口语义；
 *   - `docs/contracts/error-codes.yaml` `30009 TASK_TIMEOUT`、`30011 TASK_CANCELED`。
 *
 * 本文件是**纯 TypeScript**：不引 NestJS、不引数据库驱动（ES-10）。
 *
 * ## 裁决说明：`pending → timeout`
 *
 * `docs/domain/state-machines.md` §8 与 `docs/contracts/stream-async.md` §9.1 的
 * 状态表把 `pending` 的可转出状态写作 `running / canceled / failed`（**不含**
 * `timeout`），但 §7.2 明确要求"任务仍处 `pending` / `running` 时满 24 小时即置
 * `timeout`"。二者冲突。
 *
 * **裁决：`pending → timeout` 允许。** 依据是 I-14"任务生命周期上限 24 小时"——
 * 一个已受理但始终没被 worker 领走的任务会永远停在 `pending`，若不允许
 * `pending → timeout`，I-14 对这类任务就无法执行，24 小时上限形同虚设。
 * `running → timeout` 在两张表里本来就存在，两条路径必须对称。
 * 该裁决已登记为 C-105，需回写 `state-machines.md` §8 与 `stream-async.md` §9.1。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

/** `tasks.status` 的取值集合（与 DDL 的 CHECK 约束一致）。 */
export type TaskStatus = "pending" | "running" | "succeeded" | "failed" | "canceled" | "timeout";

/** 终态集合：这四种状态不可再转出。 */
export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = [
  "succeeded",
  "failed",
  "canceled",
  "timeout",
];

/**
 * 由**执行侧**达成的终态（OI-09 → C-151 裁决）。
 *
 * `canceled` **不在**这里：它是**人**取消的，由 `task.cancel` 留痕；
 * `succeeded` / `failed` / `timeout` 是执行器把任务推进到终态时达成的，
 * 由 `task.finish` 留痕。两者**不重叠**——同一个终态只写一个动作，
 * 写两个就是同一件事被记了两遍（其中一个必然在说谎）。
 */
export const EXECUTION_FINAL_TASK_STATUSES: readonly TaskStatus[] = [
  "succeeded",
  "failed",
  "timeout",
];

/** 任务生命周期上限：24 小时（I-14）。 */
export const TASK_MAX_LIFETIME_MS = 86_400_000;

/** 状态转移表（§9.1 状态表 + C-105 裁决）。 */
const ALLOWED_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  pending: ["running", "canceled", "failed", "timeout"],
  running: ["succeeded", "failed", "canceled", "timeout"],
  succeeded: [],
  failed: [],
  canceled: [],
  timeout: [],
};

/** 状态是否已是终态。 */
export function isTerminalStatus(status: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.includes(status);
}

/**
 * 判断一次状态转移是否合法。
 *
 * 终态不可转出；同状态不自转（`pending → pending` 不是合法转移）。
 */
export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/**
 * 取消决策（§6.1）。
 *
 * - `pending` / `running` → `cancel`：允许取消，转入 `canceled`；
 * - `canceled` → `idempotent`：幂等成功，**不**返回 `30011`（I-15）；
 * - `succeeded` / `failed` / `timeout` → `reject`：返回 `30011 TASK_CANCELED`（HTTP 409）。
 *
 * 决策是纯函数，**不抛错**——抛不抛由调用方按场景决定。
 */
export type CancelDecision =
  | { readonly kind: "cancel"; readonly next_status: "canceled"; readonly idempotent: false }
  | { readonly kind: "idempotent"; readonly next_status: "canceled"; readonly idempotent: true }
  | { readonly kind: "reject"; readonly error_code: number };

export function decideCancel(status: TaskStatus): CancelDecision {
  if (status === "canceled") {
    return { kind: "idempotent", next_status: "canceled", idempotent: true };
  }
  if (status === "pending" || status === "running") {
    return { kind: "cancel", next_status: "canceled", idempotent: false };
  }
  return { kind: "reject", error_code: ERROR_CODES.TASK_CANCELED };
}

/**
 * 构造"任务已处于终态，无法取消"的错误（`30011 TASK_CANCELED`，HTTP 409）。
 */
export function taskCanceledError(task_id: string, status: TaskStatus): PlatformError {
  return new PlatformError(ERROR_CODES.TASK_CANCELED, "任务已处于终态，无法取消", {
    task_id,
    status,
  });
}

/** 过期判定结果。 */
export interface TaskExpiryOutcome {
  /** 是否已超过任务生命周期上限。 */
  readonly expired: boolean;
  /** 过期时的目标状态（恒为 `timeout`）。 */
  readonly next_status?: "timeout";
  /**
   * 过期判定的上限值（毫秒）。
   *
   * 恒为 `86400000`（24 小时）——**不是** `manifest.runtime.timeout_ms`
   * （单次调用超时，上限 600000ms）。两者语义不同，不可混用（§7.1）。
   */
  readonly timeout_ms: number;
}

/**
 * 判断任务是否超过 24 小时生命周期上限（I-14 / §7.2）。
 *
 * 只有 `pending` / `running` 会判定过期；终态任务已经收敛，不再判定。
 */
export function evaluateTaskExpiry(input: {
  readonly created_at: Date;
  readonly status: TaskStatus;
  readonly now: Date;
}): TaskExpiryOutcome {
  if (isTerminalStatus(input.status)) {
    return { expired: false, timeout_ms: TASK_MAX_LIFETIME_MS };
  }
  const elapsed = input.now.getTime() - input.created_at.getTime();
  if (elapsed >= TASK_MAX_LIFETIME_MS) {
    return { expired: true, next_status: "timeout", timeout_ms: TASK_MAX_LIFETIME_MS };
  }
  return { expired: false, timeout_ms: TASK_MAX_LIFETIME_MS };
}

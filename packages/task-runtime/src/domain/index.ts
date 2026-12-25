/**
 * 任务切片的**领域层**：纯 TypeScript（ES-10）。
 *
 * 这一层**不含** SQL、不含 NestJS 装饰器、不含 HTTP 客户端、不含定时器。
 * 它回答三个问题：
 *
 *   ① **任务什么时候算过期**（`task-lifecycle.ts`：`pending → timeout` 的 24 小时上限）；
 *   ② **能不能从某个状态迁到另一个状态**（终态不可转出）；
 *   ③ **结果要不要外置**（`result-externality.ts`：超过 256KB 就存对象存储）。
 *
 * 三者都是**纯规则**——没有 I/O，因此能单独测到边界值。
 */

export {
  TASK_MAX_LIFETIME_MS,
  TERMINAL_TASK_STATUSES,
  canTransition,
  decideCancel,
  evaluateTaskExpiry,
  isTerminalStatus,
  taskCanceledError,
  type CancelDecision,
  type TaskExpiryOutcome,
  type TaskStatus,
} from "./task-lifecycle";
export {
  RESULT_EXTERNALIZATION_THRESHOLD_BYTES,
  RESULT_OBJECT_PREFIX,
  buildResultRef,
  measureResultBytes,
  shouldExternalizeResult,
} from "./result-externality";

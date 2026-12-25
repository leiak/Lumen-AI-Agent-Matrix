/**
 * 任务切片的**应用层**：用例编排 + 端口（Port）。
 *
 * 本层**不含** SQL、不含 NestJS 装饰器、不含 HTTP 客户端（ES-10 / ES-11 / ES-12）。
 *
 * | 文件                        | 角色                                                       |
 * | --------------------------- | ---------------------------------------------------------- |
 * | `task.repository.ts`        | `tasks` 表的持久化端口 + 结果外置端口 + 投递 / 取消端口      |
 * | `task-executor.ts`          | 任务执行端口                                                 |
 * | `task-execution.service.ts` | 执行器：过期判定 → 乐观锁抢占 → 按锁定部署执行 → 写终态      |
 * | `task-poller.ts`            | 轮询器：枚举租户 → 逐租户取 `pending` → 逐个执行              |
 * | `task-invocation.gateway.ts`| 出向调用端口（**不 import** 出向调用切片，ES-14）            |
 * | `task-gauge.counter.ts`     | 水位释放端口（D4 在途任务）                                  |
 * | `task-tenant.directory.ts`  | 租户名录端口（**不 import** 观测态切片，ES-14）              |
 * | `task-wakeup.ts`            | 唤醒信号端口                                                 |
 */

export {
  type TaskCancellationDispatcher,
  type TaskDispatcher,
  type TaskRecord,
  type TaskRepository,
  type TaskResultStore,
  type TaskScope,
  type TaskScopeResolver,
  type TaskTransitionPatch,
} from "./task.repository";
export type { TaskExecutionOutcome, TaskExecutor } from "./task-executor";
export { TaskExecutionService, type TaskExecutionOptions } from "./task-execution.service";
export { TaskPoller, type TaskPollerOptions, type TaskPollerOutcome } from "./task-poller";
export type {
  TaskInvocationCommand,
  TaskInvocationGateway,
  TaskInvocationOutcome,
} from "./task-invocation.gateway";
export type { TaskGaugeCounter } from "./task-gauge.counter";
export type { TaskTenantDirectory } from "./task-tenant.directory";
export type { TaskWakeup } from "./task-wakeup";

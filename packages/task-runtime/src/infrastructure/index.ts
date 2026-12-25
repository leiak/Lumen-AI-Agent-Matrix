/**
 * 任务切片的**基础设施层**：端口的实现（ES-12）。
 *
 * | 模块                            | 角色                                                   |
 * | ------------------------------- | ------------------------------------------------------ |
 * | `postgres-task.repository.ts`    | `tasks` 表的 PostgreSQL 实现 + 归属反查                |
 * | `s3-task-result.store.ts`        | 结果外置的对象存储实现（签名 PUT / GET，256KB 门槛）     |
 * | `task-poller.scheduler.ts`       | 轮询的定时器骨架（不重叠 / 失败不中断 / 可停止）          |
 *
 * 这一层**可以**碰数据库驱动与 HTTP 客户端；应用层与领域层不行。
 */

export { PostgresTaskRepository, PostgresTaskScopeResolver } from "./postgres-task.repository";
export {
  S3TaskResultStore,
  buildObjectUrl,
  buildResultObjectKey,
  signRequest,
  type S3FetchInitLike,
  type S3FetchLike,
  type S3FetchResponseLike,
  type S3TaskResultStoreOptions,
} from "./s3-task-result.store";
export {
  TaskPollerScheduler,
  type TaskPollRunner,
  type TaskPollerSchedulerOptions,
  type TaskSchedulerLogger,
} from "./task-poller.scheduler";

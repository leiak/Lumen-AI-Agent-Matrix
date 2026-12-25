/**
 * `@agentvisor/task-runtime` —— **异步任务执行切片**。
 *
 * 契约依据：
 *   - `docs/contracts/stream-async.md` §6 ~ §10（受理、执行、取消、外置、状态机）；
 *   - `docs/engineering/deployment-topology.md` §1（本地由 api 进程内的轮询器执行，
 *     生产由 `worker-task` 独立 Deployment 承担，api 侧 `PLATFORM_TASK_POLLER_ENABLED=false`）；
 *   - `docs/conflict-ledger.md` C-42 / C-56 / C-105 / C-109；
 *   - `docs/engineering/engineering-standards.md` ES-04 / ES-14。
 *
 * ## 这个包装什么
 *
 * | 层              | 内容                                                                 |
 * | --------------- | -------------------------------------------------------------------- |
 * | `domain`        | 任务状态机（终态不可转出）、24 小时上限、结果外置门槛（256KB）        |
 * | `application`   | 轮询器、执行器、持久化端口、出向调用端口、水位端口、租户名录端口        |
 * | `infrastructure`| PostgreSQL 实现、对象存储实现、轮询定时器骨架                          |
 *
 * ## 为什么它是**一个包**而不是两个 app 各写一份（ES-04 / ES-14）
 *
 * `apps/api`（本地形态）与 `apps/worker-task`（生产形态）**执行的是同一件事**：
 * 把 `pending` 的任务跑完。两份实现必然漂移——尤其是这三条：
 *
 *   - 24 小时上限怎么判（`pending` 也可转 `timeout`，C-105）；
 *   - 执行目标锁不锁受理时的那条部署（C-109）；
 *   - 额度在什么时候释放（进入终态时，RQ-19）。
 *
 * ES-04 禁止 `apps/` 互相 import，所以只能住在 `packages/`（ES-14 论证见
 * [工程规范 §2.2](../../docs/engineering/engineering-standards.md)）。
 *
 * ## 它**不依赖**其它垂直切片
 *
 * 本包**不 import** `@agentvisor/agent-runtime`（出向调用切片）与
 * `@agentvisor/health`（观测态切片）——垂直切片之间禁止互相依赖（ES-14）。
 * 需要它们的地方一律走**本包自己声明的端口**：
 *
 * | 本包的端口            | 由谁实现                                        |
 * | --------------------- | ----------------------------------------------- |
 * | `TaskInvocationGateway` | 出向调用切片的应用服务（结构化满足，无需适配器） |
 * | `TaskGaugeCounter`    | Redis 计数实现                                    |
 * | `TaskTenantDirectory` | 跨租户只读的租户名录实现                          |
 *
 * 实现由**应用**装配（`apps/api` 与 `apps/worker-task` 接到同一份实现）。
 *
 * ## 入口
 *
 * 根入口导出 `domain` + `application`（纯调用方不加载 `pg`）；
 * 需要具体实现时用子路径 `@agentvisor/task-runtime/infrastructure`。
 */

export * from "./domain";
export * from "./application";

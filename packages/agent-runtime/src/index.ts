/**
 * `@agentvisor/agent-runtime` —— 平台 → 智能体 的**出向调用切片**。
 *
 * 契约依据：
 *   - `docs/contracts/agent-manifest.md` §3（`runtime` / `auth` / `resources` 段）；
 *   - `docs/contracts/error-codes.yaml`（`30014` / `30001` / `20014` / `20003`）；
 *   - `docs/conflict-ledger.md` C-21（灰度权重）、C-53（智能体 200 + 非 0 code）、
 *     C-107（候选集按能力收窄）、C-109（执行目标锁定受理时的部署）、C-111（签名规范串）。
 *
 * ## 这个包装什么
 *
 * | 层              | 内容                                                                 |
 * | --------------- | -------------------------------------------------------------------- |
 * | `domain`        | 调用目标的形状、Manifest → 路由的映射、响应归一化、超时口径、灰度选路     |
 * | `application`   | 出向凭证 / HTTP 客户端 / 信封加密的端口，以及**选路→调用→归一化→落记录**的应用服务 |
 * | `infrastructure`| KMS、PostgreSQL、HTTP、Redis 的实现                                    |
 *
 * ## 为什么它是**一个包**而不是两个 app 各写一份（ES-04 / ES-14）
 *
 * ES-04 禁止 `apps/` 互相 import。编排里的 `agent` 节点要调用被编排的智能体，
 * 而"怎么解析出向凭证、怎么算签名、怎么发这个 HTTP 请求"**只有一份正确实现**：
 *
 *   - 签名规范串（C-111）改一次，两边必须同时改——否则平台直调能通、编排调不通，
 *     而且这种漂移**不会编译报错**；
 *   - 信封格式改一次，两边必须同时改——否则旧密文在一处可解、在另一处解不开。
 *
 * 所以它下沉成包。ES-14 要求"新增公共工具包必须先论证不能放进已有包"，
 * 论证见 [工程规范 §2.2](../../docs/engineering/engineering-standards.md) 的依赖表。
 *
 * ## 谁依赖它
 *
 * | 消费者                     | 用它做什么                                            |
 * | -------------------------- | ----------------------------------------------------- |
 * | `apps/api`                 | 同步 / 流式调用；异步任务的**受理**                    |
 * | `apps/worker-task`         | 异步任务的**执行**（按锁定部署发起调用，C-109）         |
 * | `apps/orchestrator-service`| 编排 `agent` 节点调用被编排的智能体                     |
 *
 * ## 分层
 *
 * 本包同时持有**端口**与**基础设施实现**。这是刻意的：端口与实现**必须同包**，
 * 否则消费方要同时依赖两个包，而这两个包的版本会各自漂移。
 *
 * 对 `apps/` 而言，本包整体处于 `infrastructure` 位置——
 * 只有它可以碰 KMS 与数据库驱动（ES-12）。
 *
 * **它与 `@agentvisor/task-runtime`（任务执行切片）之间没有编译期依赖**：
 * 垂直切片之间禁止互相依赖（ES-14）。任务切片自己声明 `TaskInvocationGateway`
 * 端口，由本包的 `AgentInvocationService` **结构化**地满足——不需要适配器类。
 */

export * from "./domain";
export * from "./application";
export * from "./infrastructure";

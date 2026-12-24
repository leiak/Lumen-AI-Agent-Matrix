/**
 * `@agentvisor/orchestration` —— 编排 DSL 语义内核。
 *
 * ## 这个包装什么、不装什么
 *
 * 装：
 *   - **类型投影**（`dsl.ts`）——由生成物派生的判别联合；
 *   - **图算法**（`graph.ts`）——环检测、入度、可达性；
 *   - **表达式静态分析**（`expressions.ts`）——插值配对与引用抽取；
 *   - **校验管线**（`validator.ts`）——JSON Schema + O-01 ~ O-06 + 表达式检查；
 *   - **钉扎守卫**（`pinning.ts`）——`schema_version` 支持性 + O-07 不可变性。
 *
 * 不装：
 *   - 任何 **IO**——查库、提交 Temporal、写执行态镜像，全部在 `apps/` 里；
 *   - 任何 **HTTP / NestJS**——这是 ES-10 要求的纯领域层；
 *   - 任何 **自研 DAG 执行引擎**——执行由 Temporal 承载（ADR-0004）；
 *   - 任何 **执行期语义**（节点调度、边点亮、并行聚合）——它住在
 *     `apps/orchestrator-service/src/domain/execution/`，理由见那个目录的文件头
 *     （Temporal workflow 沙箱只允许零依赖模块，本包的出口带着 `ajv`）。
 *
 * ## 为什么它是**独立**的包（ES-14 论证）
 *
 * 编排 DSL 的语义需要被**两个进程**同时使用：`apps/api` 校验它、
 * `apps/orchestrator-service` 执行它。ES-04 禁止 `apps/` 互相 import，
 * 因此共享部分只能落在 `packages/`。而它**进不了已有的包**：
 *
 *   - `packages/protocol` 是**契约层**——只放协议、错误码、生成物与协议级派生，
 *     放图算法会让"契约"与"算法"耦合；
 *   - `packages/db` / `packages/tenancy` / `packages/health` 各自有明确职责，
 *     与编排语义无关；
 *   - `packages/worker-runtime` 是**运行时基座**，不是领域语义。
 *
 * 因此它是一个**新的领域语义包**，依赖方向是单向的：
 * `packages/orchestration → packages/protocol`。
 */

export * from "./dsl";
export * from "./graph";
export * from "./expressions";
export * from "./validator";
export * from "./pinning";

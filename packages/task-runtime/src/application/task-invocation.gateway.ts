/**
 * 任务执行器要用的**出向调用端口**（Port）。
 *
 * 契约依据：
 *   - `docs/contracts/stream-async.md` §5（异步任务的调用语义）、§9.1（任务状态表）；
 *   - `docs/conflict-ledger.md` C-109（执行目标锁定受理时的部署）、
 *     C-53（只有智能体 → 平台方向允许 200 + 非 0 code）；
 *   - `docs/engineering/engineering-standards.md` §2.2（垂直切片之间禁止互相依赖）。
 *
 * ## 为什么这里有**一个端口**而不是直接依赖出向调用切片
 *
 * 任务执行器最终要把请求发给智能体，而"怎么发"住在**出向调用切片**
 * （`@agentvisor/agent-runtime`）。但垂直切片之间**禁止**互相依赖（ES-14）——
 * 一旦 `packages/task-runtime` 直接 import `@agentvisor/agent-runtime`，
 * 就等于在两个切片之间拉了一条编译期依赖，"出向调用的口径"就有机会被两处各改一次。
 *
 * 所以本文件声明一个**形状刻意保持纯数据**的端口：任务切片只说
 * "我需要一个能按锁定部署发起调用的东西"，**不关心**它怎么选路、怎么签名、
 * 怎么归一化包络——那些是出向调用切片内部的细节。
 *
 * ## 形状为什么是"纯数据"而不是"复用出向切片的类型"
 *
 * 端口的方法签名一旦引用出向切片的类型（`InvocationRoute` 等），
 * 任务切片就又依赖上它了。所以这里的命令与结果**只含标量与 JSON**：
 * 结构上完全一致即可满足（TypeScript 的结构化类型），
 * 两个切片各自定义、互不引用，却能对上。
 *
 * ## 实现是谁
 *
 * 出向调用切片的应用服务（`AgentInvocationService`）**结构上**满足本端口——
 * 应用层不需要写适配器类，直接把它装配进 `TaskExecutionService` 即可。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/**
 * 一次"按**锁定部署**发起"的出向调用命令。
 *
 * `deployment_id` 是**受理时**选中的那条部署（C-109）：执行时**不得**重新灰度，
 * 否则同一次任务会在执行时被路由到另一个版本上。
 */
export interface TaskInvocationCommand {
  /** 受理时选中的部署 ID。 */
  readonly deployment_id: string;
  /** 能力名。 */
  readonly capability: string;
  /** 业务入参（受理载荷里的 `input`）。 */
  readonly input: Record<string, unknown>;
  /** 单次调用超时（毫秒）；缺省走路由自带的超时。 */
  readonly timeout_ms?: number;
  /** 取消关联键（异步 = `task_id`，C-42）。 */
  readonly cancel_key?: string;
}

/** 一次出向调用的结果（归一化之后）。 */
export interface TaskInvocationOutcome {
  /** `call_<26 位 ULID>`；异步执行器据此回填 `tasks.call_id`。 */
  readonly call_id: string;
  /** 归一化后的 `data`（智能体返回的业务结果）。 */
  readonly data: Record<string, unknown> | null;
  /** 智能体侧的 HTTP 状态码。 */
  readonly upstream_status: number;
  /** 端到端耗时（毫秒）。 */
  readonly elapsed_ms: number;
  /** 响应体字节数（写 `call_records.output_size`）。 */
  readonly output_bytes: number;
}

/** 出向调用端口。 */
export interface TaskInvocationGateway {
  /**
   * 按**锁定部署**发起一次出向调用。
   *
   * @throws PlatformError 智能体不存在 / 已禁用 / 离线 / 能力不存在 / 智能体侧拒绝。
   */
  invokeLocked(ctx: RequestContext, command: TaskInvocationCommand): Promise<TaskInvocationOutcome>;
}

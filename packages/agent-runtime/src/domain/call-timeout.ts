/**
 * 单次调用超时判定（领域内核）。
 *
 * **契约依据**：
 *   - `docs/contracts/stream-async.md` §5.3（超时与心跳）；
 *   - `docs/contracts/stream-async.md` §7.1（两个"超时"必须区分）；
 *   - `docs/contracts/openapi.yaml` 的 `InvokeRequest.options.timeout_ms`
 *     （`minimum: 100`，`maximum: 600000`）；
 *   - `docs/contracts/orchestration.md` §2.9（节点 `timeout_ms` 取节点与
 *     Manifest `runtime.timeout_ms` 中**更严格**者）、§8.4（`30017` 节点超时）。
 *
 * 本文件是**纯 TypeScript**：不引 NestJS、不引数据库驱动（ES-10）。
 *
 * ## 它的家
 *
 * 住在 `@agentvisor/agent-runtime`——单次调用超时的口径同时服务 api 直调与
 * 编排 agent 节点（ES-04 / ES-14）。**收紧永远生效、放宽永远不生效**这条规则
 * 必须只有一份实现。
 *
 * ## 规则
 *
 * ```text
 * effective = min(manifest.runtime.timeout_ms,
 *                 options.timeout_ms,          // 缺省表示不额外收紧
 *                 deployment.config.timeout_ms, // 缺省表示不额外收紧
 *                 600000)                      // 硬上限
 * ```
 *
 * 三者取**最小**而不是"后者覆盖前者"：调用方声明的 5 秒不能把智能体自述的
 * 60 秒拉长，部署配置同理。**收紧永远生效，放宽永远不生效**。
 *
 * ## 为什么要连"**谁赢了**"一起算出来
 *
 * 超时之后报什么错，取决于**哪一条**超时先到期：
 *
 * | 谁赢了           | 编排里的错误码 | 含义                                   |
 * | ---------------- | -------------- | -------------------------------------- |
 * | `options`（节点自己的 `timeout_ms`） | `30017` | 编排节点超时（治理层）                 |
 * | `manifest` / `deployment`             | `30002` | 智能体侧超时（传输层）                 |
 * | `platform`（平台的硬上限/下限）       | `30002` | 智能体侧超时（被平台的上限截断）       |
 *
 * 这两种超时的**运维含义完全不同**：`30017` 要去改 DSL 或调大节点超时，
 * `30002` 要去查智能体自己。所以"只算出 effective、不知道谁赢了"是不够的——
 * 抄一遍 min 逻辑来判来源，就会出现两份口径。
 *
 * ## 与任务生命周期上限的关系
 *
 * 这里的 `effective` 只约束**一次 HTTP 调用**；异步任务整体存活 24 小时
 * 是另一件事（§7.1："两者互不覆盖"）。两者不要混进同一个常量。
 */

/** 单次调用超时的硬上限：10 分钟。 */
export const CALL_TIMEOUT_MAX_MS = 600_000;

/** 单次调用超时的硬下限：100ms（OpenAPI `minimum`）。 */
export const CALL_TIMEOUT_MIN_MS = 100;

/**
 * 超时的**来源**——谁的那条超时最终生效了。
 *
 * `caller` 在 api 直调里是"请求里声明的 `options.timeout_ms`"，
 * 在编排里是"节点的 `timeout_ms`"——同一个端口，两种叫法。
 */
export type CallTimeoutSource = "caller" | "manifest" | "deployment" | "platform";

/** 超时判定结果。 */
export interface ResolvedCallTimeout {
  /** 生效的单次调用超时（毫秒）。 */
  readonly effective_ms: number;
  /** 谁的那条超时赢了。 */
  readonly source: CallTimeoutSource;
}

/** 计算单次调用超时所需的输入。 */
export interface CallTimeoutInput {
  /** Manifest `runtime.timeout_ms`。 */
  readonly manifest_timeout_ms: number | undefined;
  /** 请求里的 `options.timeout_ms`（编排里是节点的 `timeout_ms`）。 */
  readonly options_timeout_ms: number | undefined;
  /** 部署级配置 `config.timeout_ms`。 */
  readonly deployment_timeout_ms: number | undefined;
}

/** 候选超时（值 + 来源）。 */
interface TimeoutCandidate {
  readonly ms: number;
  readonly source: CallTimeoutSource;
}

/** 一个数是不是"可用的超时"（有限、正数）。 */
function isUsableTimeout(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0;
}

/**
 * 算出生效超时**以及它来自谁**。
 *
 * 缺省值：`manifest_timeout_ms` 缺省时用硬上限 `600000`——
 * "没有声明超时"不等于"无限等待"。
 */
export function resolveCallTimeout(input: CallTimeoutInput): ResolvedCallTimeout {
  const candidates: TimeoutCandidate[] = [{ ms: CALL_TIMEOUT_MAX_MS, source: "platform" }];

  if (isUsableTimeout(input.manifest_timeout_ms)) {
    candidates.push({ ms: input.manifest_timeout_ms, source: "manifest" });
  }
  if (isUsableTimeout(input.options_timeout_ms)) {
    candidates.push({ ms: input.options_timeout_ms, source: "caller" });
  }
  if (isUsableTimeout(input.deployment_timeout_ms)) {
    candidates.push({ ms: input.deployment_timeout_ms, source: "deployment" });
  }

  let smallest = candidates[0] as TimeoutCandidate;
  for (const candidate of candidates) {
    if (candidate.ms < smallest.ms) {
      smallest = candidate;
    }
  }

  const effective = Math.max(CALL_TIMEOUT_MIN_MS, Math.min(smallest.ms, CALL_TIMEOUT_MAX_MS));
  // 生效值与候选值不等 ⇒ 是平台的硬上限/硬下限改写了它 ⇒ 来源是"平台"。
  const source: CallTimeoutSource = effective === smallest.ms ? smallest.source : "platform";
  return { effective_ms: effective, source };
}

/**
 * 计算生效的单次调用超时（毫秒）。
 *
 * 只要数值时用这个；要区分"谁赢了"时用 {@link resolveCallTimeout}。
 */
export function effectiveCallTimeoutMs(input: CallTimeoutInput): number {
  return resolveCallTimeout(input).effective_ms;
}

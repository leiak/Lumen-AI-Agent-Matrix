/**
 * 适配调用的**应用服务**：查 Profile → 过能力闸门 → 算超时 → 执行 → 归一化。
 *
 * **契约依据**：[适配器契约](../../../../docs/contracts/adapter-contract.md)
 * §3.3（调用期拦截）、§6（错误翻译）、§7.1（调用阶段）、§7.2（超时语义）、
 * §7.3（取消信号透传）。
 *
 * ## 这一层做什么、不做什么
 *
 * | 做                                   | 不做                                   |
 * | ------------------------------------ | -------------------------------------- |
 * | 查 Profile（未注册 → `20015`）       | **不**解析上游响应（Adapter 负责）    |
 * | 过能力闸门（`30003`/`30007`/`30008`）| **不**校验输出 schema（平台在包络归一后做）|
 * | 算生效超时并挂 `AbortSignal`        | **不**做权限判定 / 限流 / 编排        |
 * | 把**未分类**的异常收敛成 `30004`    | **不**吞码（§6.3 规则 6）             |
 *
 * ## 为什么"未注册 Profile"在这里才拦
 *
 * 契约 §3.3 说「注册期拦截；**运行时同样拦截**」。注册期那道在
 * `apps/api` 的 Manifest 校验里；运行期这道在**这里**——
 * 因为 Profile 可能是在平台启动之后才装载的（动态装载的 Profile），
 * 运行期是最后一道闸。
 *
 * ## 取消**不是**一个错误码（契约 §7.3）
 *
 * 契约 §7.3 写「`AbortError` **不得**被包装成 `30004 ADAPTER_ERROR`，
 * 须保留取消语义」。所以取消的结果**不是**失败包络——
 * 调用方放弃了这次调用，它既不是失败也不是成功。
 *
 * 因此结果是一个**判别联合**：`status` 为 `"canceled"` 时**没有**包络。
 * 平台侧据此把这次调用记成"已取消"，而不是记一条失败调用记录。
 *
 * 超时则不同：契约 §7.2 明确要求构造 `30002 AGENT_TIMEOUT`，
 * 所以超时走**失败包络**。区分二者靠的是**中止原因**——
 * 服务自己 `abort()` 时会带上原因字符串，不必去猜异常文案。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import {
  adapterFailureEnvelope,
  evaluateCapabilityGate,
  effectiveAdapterTimeoutMs,
  type AdapterContext,
  type AdapterEnvelope,
  type AdapterProfile,
  type AdapterRequest,
  type AdapterResponse,
} from "../domain";

import { defaultAdapterRegistry, type AdapterRegistry } from "./adapter-registry";

/** 中止原因：超时。 */
export const ABORT_REASON_TIMEOUT = "adapter-timeout";
/** 中止原因：调用方取消。 */
export const ABORT_REASON_CANCELED = "adapter-canceled";

/** 一次适配调用的输入。 */
export interface AdapterExecutionInput {
  /** Profile 标识（= Manifest `runtime.adapter`）。 */
  readonly profile_id: string;
  /** 统一调用请求。 */
  readonly request: AdapterRequest;
  /** 平台注入的调用上下文。 */
  readonly context: AdapterContext;
}

/**
 * 一次适配调用的结果。
 *
 * `status = "canceled"` 时**没有** `envelope`——取消不是错误（契约 §7.3）。
 */
export type AdapterExecutionOutcome =
  | {
      readonly status: "succeeded" | "failed";
      readonly envelope: AdapterEnvelope;
      /** 异步受理结果。 */
      readonly task?: AdapterResponse["task"];
      /** Adapter 实际耗时（毫秒）。 */
      readonly elapsed_ms?: number;
    }
  | {
      readonly status: "canceled";
      /** 从发起调用到取消的耗时（毫秒）。 */
      readonly elapsed_ms?: number;
    };

/**
 * 适配执行服务。
 *
 * 构造参数**可选**：默认用进程内单例注册表。
 */
export class AdapterExecutionService {
  constructor(private readonly registry: AdapterRegistry = defaultAdapterRegistry) {}

  /**
   * 执行一次适配调用。
   *
   * **不抛错**：上游失败由 Adapter 构造失败包络返回；这里只抛
   * "Profile 不存在"这种**平台侧**的硬错误。
   */
  async execute(input: AdapterExecutionInput): Promise<AdapterExecutionOutcome> {
    const profile = this.registry.get(input.profile_id);
    if (profile === undefined) {
      throw new Error(
        `adapter profile 未注册：${input.profile_id}（adapted 模式必须声明已注册的 runtime.adapter）`,
      );
    }

    const gate = evaluateCapabilityGate({
      profile,
      capability: input.request.capability,
      stream: input.request.options.stream,
      async: input.request.options.async,
    });
    if (!gate.ok) {
      return {
        status: "failed",
        envelope: adapterFailureEnvelope(gate.code, input.context, gate.details),
      };
    }

    const timeoutMs = effectiveAdapterTimeoutMs({
      manifest_timeout_ms: input.context.runtime.timeout_ms || input.context.timeout_ms,
      options_timeout_ms: input.request.options.timeout_ms,
      deployment_timeout_ms: readDeploymentTimeout(input.context),
    });

    return this.runWithTimeout(profile, input, timeoutMs);
  }

  /** 在超时信号下执行，并收敛异常。 */
  private async runWithTimeout(
    profile: AdapterProfile,
    input: AdapterExecutionInput,
    timeoutMs: number,
  ): Promise<AdapterExecutionOutcome> {
    const startedAt = Date.now();
    const controller = new AbortController();

    const timer = setTimeout(() => {
      controller.abort(ABORT_REASON_TIMEOUT);
    }, timeoutMs);

    const onCallerAbort = (): void => {
      controller.abort(ABORT_REASON_CANCELED);
    };
    if (input.context.signal?.aborted === true) {
      onCallerAbort();
    } else {
      input.context.signal?.addEventListener("abort", onCallerAbort, { once: true });
    }

    const context: AdapterContext = { ...input.context, signal: controller.signal };

    try {
      const response = await this.invokeAdapter(profile, input, context);
      const elapsed = Date.now() - startedAt;
      return {
        status: response.envelope.code === ERROR_CODES.OK ? "succeeded" : "failed",
        envelope: response.envelope,
        task: response.task,
        elapsed_ms: response.elapsed_ms ?? elapsed,
      };
    } catch (error) {
      const elapsed = Date.now() - startedAt;
      if (controller.signal.aborted) {
        const reason = controller.signal.reason as string | undefined;
        if (reason === ABORT_REASON_TIMEOUT) {
          return {
            status: "failed",
            envelope: adapterFailureEnvelope(ERROR_CODES.AGENT_TIMEOUT, input.context, {
              adapter_type: profile.id,
              timeout_ms: timeoutMs,
              elapsed_ms: elapsed,
            }),
            elapsed_ms: elapsed,
          };
        }
        // 调用方取消：不是错误，不构造失败包络（契约 §7.3）。
        return { status: "canceled", elapsed_ms: elapsed };
      }
      return {
        status: "failed",
        envelope: adapterFailureEnvelope(ERROR_CODES.ADAPTER_ERROR, input.context, {
          adapter_type: profile.id,
          reason: error instanceof Error ? error.message : String(error),
          timeout_ms: timeoutMs,
          elapsed_ms: elapsed,
        }),
        elapsed_ms: elapsed,
      };
    } finally {
      clearTimeout(timer);
      input.context.signal?.removeEventListener("abort", onCallerAbort);
    }
  }

  /** 调用 Adapter 实现。 */
  private async invokeAdapter(
    profile: AdapterProfile,
    input: AdapterExecutionInput,
    context: AdapterContext,
  ): Promise<AdapterResponse> {
    const adapter = this.registry.getAdapter(profile.id, profile.version);
    if (adapter === undefined) {
      throw new Error(`adapter profile 未注册：${profile.id}@${profile.version}`);
    }
    return adapter.invoke(input.request, context);
  }
}

/** 部署配置里的超时上限（`adapter_config.timeout_ms`）。 */
function readDeploymentTimeout(context: AdapterContext): number | undefined {
  const raw = context.adapter_config?.["timeout_ms"];
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

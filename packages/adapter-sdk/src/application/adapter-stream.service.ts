/**
 * 流式适配调用的**应用服务**：查 Profile → 过能力闸门 → 开流 → 重排事件。
 *
 * **契约依据**：[适配器契约 §4](../../../../docs/contracts/adapter-contract.md)
 * 「谁负责 SSE 事件序列」= Adapter；[流式与异步契约 §2](../../../../docs/contracts/stream-async.md)
 * 的序列不变量与 `seq` 规则；契约 §7.2（流式超时）与 §7.3（取消信号透传）。
 *
 * ## 为什么开流与执行分开成两个服务
 *
 * 同步调用返回**一个包络**，流式调用返回**一个事件流**——两者的返回类型不同，
 * 混在一个服务里会让调用方的类型退化成联合类型，判别起来全靠 `as`。
 * 两者的**前半段**（查 Profile、过闸门）是同一套规则，所以规则住在领域层，
 * 两个服务各自编排。
 *
 * ## 为什么能力闸门不通过时**返回事件流**而不是抛错
 *
 * 闸门不通过意味着"这条流会以错误收尾"——而流式契约要求流以
 * `start → … → end | error` 收尾（I-S1 / I-S2）。抛错会让调用方无法区分
 * "闸门拦下了"与"流开了但中途失败"，两条路径的**最终形状**却是一样的。
 * 所以这里返回一条"只含 `start` + `error`"的流：错误码原样带出去，
 * 调用方不需要解析异常文案。
 *
 * ## 取消与超时的收尾不同
 *
 * - **超时** → `error(30002 AGENT_TIMEOUT)`（契约 §7.2 明确要求）；
 * - **取消** → 直接 `end`（契约 §7.3：取消不是错误；而且取消的典型来源是
 *   客户端断开，连接已经不存在，没有人会读到这条 `end`）。
 */

import { ERROR_CODES, newId } from "@agentvisor/protocol";

import {
  evaluateCapabilityGate,
  effectiveAdapterTimeoutMs,
  normalizeAdapterStream,
  type AdapterContext,
  type AdapterRequest,
  type AdapterStreamEvent,
} from "../domain";

import { ABORT_REASON_CANCELED, ABORT_REASON_TIMEOUT } from "./adapter-execution.service";
import { defaultAdapterRegistry, type AdapterRegistry } from "./adapter-registry";
import { singlePassStream } from "./async-iterable";

/** 一次流式适配调用的输入。 */
export interface AdapterStreamInput {
  /** Profile 标识（= Manifest `runtime.adapter`）。 */
  readonly profile_id: string;
  /** 统一调用请求。 */
  readonly request: AdapterRequest;
  /** 平台注入的调用上下文。 */
  readonly context: AdapterContext;
}

/** 一次流式适配调用的结果。 */
export interface AdapterStreamOutcome {
  /** 归一化后的事件流。 */
  readonly events: AsyncIterable<AdapterStreamEvent>;
  /** 本次流对应的 span 标识（所有事件都带它）。 */
  readonly span_id: string;
}

/** 适配流式调用服务。 */
export class AdapterStreamService {
  constructor(private readonly registry: AdapterRegistry = defaultAdapterRegistry) {}

  /**
   * 打开一条流式适配调用。
   *
   * Profile 未注册时**拒绝**（平台侧的硬错误），而不是抛同步异常——
   * 调用方一律 `await`，同步抛出会绕过 `await` 的错误处理。
   */
  openStream(input: AdapterStreamInput): Promise<AdapterStreamOutcome> {
    const profile = this.registry.get(input.profile_id);
    if (profile === undefined) {
      return Promise.reject(
        new Error(
          `adapter profile 未注册：${input.profile_id}（adapted 模式必须声明已注册的 runtime.adapter）`,
        ),
      );
    }

    const timeoutMs = effectiveAdapterTimeoutMs({
      manifest_timeout_ms: input.context.runtime.timeout_ms || input.context.timeout_ms,
      options_timeout_ms: input.request.options.timeout_ms,
      deployment_timeout_ms: readDeploymentTimeout(input.context),
    });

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
    const spanId = newId("span");

    const gate = evaluateCapabilityGate({
      profile,
      capability: input.request.capability,
      stream: true,
      async: input.request.options.async,
    });

    const source = gate.ok
      ? this.openAdapterStream(profile.id, profile.version, input, context)
      : errorOnlySource(input.context, gate.code);

    const events = normalizeAdapterStream(guardAbort(source, controller.signal, input.context), {
      trace_id: input.context.trace_id,
      span_id: spanId,
      capability: input.request.capability,
    });

    return Promise.resolve({
      events: withCleanup(events, () => {
        clearTimeout(timer);
        input.context.signal?.removeEventListener("abort", onCallerAbort);
      }),
      span_id: spanId,
    });
  }

  /** 调用 Adapter 的流式实现。 */
  private openAdapterStream(
    profileId: string,
    version: string,
    input: AdapterStreamInput,
    context: AdapterContext,
  ): AsyncIterable<AdapterStreamEvent> {
    const adapter = this.registry.getAdapter(profileId, version);
    if (adapter === undefined) {
      throw new Error(`adapter profile 未注册：${profileId}@${version}`);
    }
    return adapter.invokeStream(input.request, context);
  }
}

/** 只含一个 `error` 事件的源（能力闸门不通过时用）。 */
function errorOnlySource(ctx: AdapterContext, code: number): AsyncIterable<AdapterStreamEvent> {
  return singlePassStream([
    {
      event: "error",
      data: { trace_id: ctx.trace_id, span_id: "", code },
    },
  ]);
}

/**
 * 把"中止"翻译成**收尾事件**，而不是让 `AbortError` 冒到归一化层。
 *
 * 契约 §7.3 明写「`AbortError` **不得**被包装成 `30004 ADAPTER_ERROR`」——
 * 归一化层的兜底分支恰好会把未分类异常变成 `30004`，所以中止必须在这里
 * 先被接住，转成明确的收尾事件。
 *
 * ## 为什么要**竞速**而不是"等上游自己醒"
 *
 * 上游是**别人写的代码**。如果 Adapter 在收到取消信号后没有及时停下
 * （比如它正卡在一个不会因为 `abort` 而失败的 `await` 上），平台就会
 * 跟着它一起卡住——调用方断开连接了，平台的流却还开着，资源不释放。
 *
 * 所以这里不是"等上游抛错再翻译"，而是**中止与取数竞速**：
 * 中止一旦发生，平台立刻收尾，不再等上游。
 * 这既保证了取消的及时性（契约 §7.3 的"取消信号透传"），
 * 也保证平台自身不会因为一个不守规矩的 Adapter 而泄漏。
 */
async function* guardAbort(
  source: AsyncIterable<AdapterStreamEvent>,
  signal: AbortSignal,
  ctx: AdapterContext,
): AsyncIterable<AdapterStreamEvent> {
  const iterator = source[Symbol.asyncIterator]();
  try {
    for (;;) {
      const step = await raceAbort(iterator.next(), signal);
      if (step === ABORTED) {
        yield terminalEvent(ctx, signal.reason);
        return;
      }
      if (step.done === true) {
        break;
      }
      yield step.value;
    }
  } catch (error) {
    // 上游在中止**之前**就抛了错：这不是取消，是真实的失败，交给归一化层兜底。
    if (!signal.aborted) {
      throw error;
    }
    yield terminalEvent(ctx, signal.reason);
    return;
  }
  if (signal.aborted) {
    yield terminalEvent(ctx, signal.reason);
  }
}

/** 中止竞速的哨兵值。 */
const ABORTED = Symbol("aborted");

/**
 * 让"取下一个事件"与"中止"竞速。
 *
 * 中止先到 → 返回 {@link ABORTED}；取数先到 → 返回取数结果。
 * 落败的那一方仍然挂着一个 promise，但它的异常已被挂上处理器，
 * 不会变成无人处理的拒绝。
 */
function raceAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T | typeof ABORTED> {
  if (signal.aborted) {
    return Promise.resolve(ABORTED);
  }
  return new Promise<T | typeof ABORTED>((resolve, reject) => {
    const onAbort = (): void => {
      signal.removeEventListener("abort", onAbort);
      resolve(ABORTED);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/** 中止对应的收尾事件：超时 → `error(30002)`；取消 → `end`。 */
function terminalEvent(ctx: AdapterContext, reason: unknown): AdapterStreamEvent {
  if (reason === ABORT_REASON_TIMEOUT) {
    return {
      event: "error",
      data: {
        trace_id: ctx.trace_id,
        span_id: "",
        code: ERROR_CODES.AGENT_TIMEOUT,
        message: "adapter invocation timeout",
      },
    };
  }
  return { event: "end", data: { trace_id: ctx.trace_id, span_id: "" } };
}

/**
 * 流结束时清理定时器与监听器。
 *
 * 清理**只跑一次**——流被正常读完、被中止、或中途抛错，都只清一次；
 * 重复清理会让 `removeEventListener` 变成无操作，无害但没必要。
 */
async function* withCleanup(
  source: AsyncIterable<AdapterStreamEvent>,
  cleanup: () => void,
): AsyncIterable<AdapterStreamEvent> {
  const iterator = source[Symbol.asyncIterator]();
  try {
    for (;;) {
      const step = await iterator.next();
      if (step.done === true) {
        return;
      }
      yield step.value;
    }
  } finally {
    cleanup();
  }
}

/** 部署配置里的超时上限（`adapter_config.timeout_ms`）。 */
function readDeploymentTimeout(context: AdapterContext): number | undefined {
  const raw = context.adapter_config?.["timeout_ms"];
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

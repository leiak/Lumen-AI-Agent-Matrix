/**
 * 流式事件序列的**重排与补齐**（契约 §4 + 流式契约 §2 / §3 / §4）。
 *
 * **契约依据**：
 *   - [适配器契约 §4](../../../../docs/contracts/adapter-contract.md)：
 *     adapted 模式下「**谁**负责 SSE 事件序列」= Adapter——「Adapter 重排/补齐事件序列」，
 *     「**谁**负责 `seq`」= Adapter——「Adapter 分配 `seq`（从 1 单调递增）」；
 *   - [流式与异步契约 §2](../../../../docs/contracts/stream-async.md)：
 *     `start → (delta | ping)* → end | error`，`delta.seq` 从 1 单调递增，
 *     `ping` / `start` / `end` / `error` 不携带 `seq`；
 *   - 序列违规记 `30015 STREAM_PROTOCOL_VIOLATION`。
 *
 * ## 为什么**重排**而不是"校验后透传"
 *
 * 上游是私有协议：它可能没有 `start`、可能自带自己的 `seq`（OpenAI 兼容的
 * chunk 序号就不是从 1 开始的）、可能用 `[DONE]` 而不是 `end`。
 * 契约 §5.2 明确写「`seq` 由 Adapter 重新编号，**不透传**上游序号」——
 * 所以这里是**重排**：Adapter 拥有 `seq` 的分配权，上游的序号一律丢弃。
 *
 * 平台侧收到的事件流因此**永远是**契约形状的，调用方不需要知道上游是什么协议。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import type { AdapterStreamEvent } from "./adapter-contract";
import { failureMessage } from "./error-translation";

/** 重排时需要的上下文。 */
export interface StreamNormalizationContext {
  readonly trace_id: string;
  readonly span_id: string;
  /** 被调用的能力名（写进 `start` 事件与错误详情）。 */
  readonly capability: string;
}

/** 构造一个事件。 */
function makeEvent(
  type: AdapterStreamEvent["event"],
  ctx: StreamNormalizationContext,
  data: Partial<AdapterStreamEvent["data"]> = {},
): AdapterStreamEvent {
  return {
    event: type,
    data: {
      trace_id: ctx.trace_id,
      span_id: ctx.span_id,
      ...data,
    },
  };
}

/** 构造一个 `error` 事件。 */
function makeErrorEvent(
  ctx: StreamNormalizationContext,
  code: number,
  message?: string,
): AdapterStreamEvent {
  return makeEvent("error", ctx, {
    code,
    message: message ?? failureMessage(code),
  });
}

/**
 * 把上游的原始事件流**重排**成契约形状。
 *
 * 保证：
 *   - 第一个事件恒为 `start`；
 *   - `delta.seq` 从 1 开始严格单调递增（上游的序号被丢弃）；
 *   - `ping` / `start` / `end` / `error` 不带 `seq`；
 *   - 以 `end` 或 `error` 收尾；上游提前断开时补一个 `error`（`30015`）。
 */
export async function* normalizeAdapterStream(
  source: AsyncIterable<AdapterStreamEvent>,
  ctx: StreamNormalizationContext,
): AsyncIterable<AdapterStreamEvent> {
  yield makeEvent("start", ctx, { capability: ctx.capability });

  let seq = 0;
  let terminated = false;

  try {
    for await (const raw of source) {
      if (terminated) {
        // `end` / `error` 之后上游还在吐事件：契约要求终态之后不再有事件
        // （状态机 `end --> [*]` / `error --> [*]`）。这里直接丢弃，
        // 不再补第二个终态。
        continue;
      }

      switch (raw.event) {
        case "start":
          // I-S3：`start` 之后不得再次出现 `start`。上游的 `start` 被丢弃，
          // 平台侧的 `start` 已经发过了。
          continue;
        case "delta": {
          seq += 1;
          yield makeEvent("delta", ctx, {
            seq,
            content: raw.data.content,
            usage: raw.data.usage,
          });
          continue;
        }
        case "ping":
          yield makeEvent("ping", ctx);
          continue;
        case "end": {
          terminated = true;
          yield makeEvent("end", ctx, {
            finish_reason: raw.data.finish_reason,
            usage: raw.data.usage,
          });
          continue;
        }
        case "error": {
          terminated = true;
          yield makeErrorEvent(ctx, raw.data.code ?? ERROR_CODES.ADAPTER_ERROR, raw.data.message);
          continue;
        }
        default:
          continue;
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    yield makeErrorEvent(ctx, ERROR_CODES.ADAPTER_ERROR, message);
    return;
  }

  if (!terminated) {
    // I-S2：必须以 `end` 或 `error` 收尾；连接在收尾事件前断开视为断流。
    yield makeErrorEvent(
      ctx,
      ERROR_CODES.STREAM_PROTOCOL_VIOLATION,
      "stream ended without terminal event",
    );
  }
}

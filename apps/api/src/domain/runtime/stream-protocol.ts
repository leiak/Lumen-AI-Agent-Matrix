/**
 * SSE 事件协议校验（领域内核）。
 *
 * **契约依据**：
 *   - `docs/contracts/stream-async.md` §2 不变量 I-S1 ~ I-S4
 *     （首事件必须是 `start`；必须以 `end` / `error` 收尾；`start` 之后不得再 `start`；
 *     `ping` 不携带 `seq` 也不推进 `seq` 计数）；
 *   - `docs/contracts/stream-async.md` §3 / §3.1：事件类型集合恒为
 *     `start / delta / ping / error / end`，且**所有事件**必须携带
 *     `trace_id` 与 `span_id`（含 `ping`、`error`）；
 *   - `docs/contracts/stream-async.md` §4：`seq` 严格递增、可跳号、缺失即断流；
 *     `30015` 的 `details` 必填 `capability` / `reason`，序列类违规另带
 *     `expected_seq` / `actual_seq`；
 *   - `docs/contracts/error-codes.yaml` `30015 STREAM_PROTOCOL_VIOLATION`。
 *
 * 本文件是**纯 TypeScript**：不引 NestJS、不引数据库驱动（ES-10）。
 *
 * ## 判定顺序
 *
 * 顺序本身是契约的一部分，四个检查依次进行：
 *
 * 1. **已收尾**——`end` / `error` 之后不得再有事件（I-S2 的推论）；
 * 2. **标识字段**——`trace_id` / `span_id` 必带（§3.1 明确映射到 `30015`）；
 * 3. **事件类型**——必须是五个已知类型之一；
 * 4. **序列状态机**——I-S1 / I-S3 / `seq` 规则。
 *
 * 标识字段检查必须排在序列状态机之前：否则一个「首个事件是 `ping` 且缺 `span_id`」
 * 的流会被报成"首个事件不是 start"，运维看到的错误原因与真实缺陷不符。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

/** 事件类型集合（与 `openapi.yaml` 的 `StreamEvent` 枚举逐字一致）。 */
export const STREAM_EVENT_TYPES = ["start", "delta", "ping", "error", "end"] as const;

export type StreamEventType = (typeof STREAM_EVENT_TYPES)[number];

/** 上游送来的一个 SSE 事件（已剥掉 `event:` / `data:` 前缀）。 */
export interface StreamEventInput {
  readonly event: string;
  readonly data: Record<string, unknown>;
}

/**
 * 协议判定结果。
 *
 * `ok: false` 时 `reason` 必填；序列类违规额外给出 `expected_seq`（平台期望收到的
 * 下一个 `seq`）与 `actual_seq`（实际收到的 `seq`，缺失时为 `null`）。
 */
export type StreamProtocolVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly expected_seq?: number;
      readonly actual_seq?: number | null;
    };

/** 校验器的内部状态。 */
type ValidatorState = "expect_start" | "streaming" | "terminated";

function isKnownEventType(value: string): value is StreamEventType {
  return (STREAM_EVENT_TYPES as readonly string[]).includes(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * SSE 事件序列校验器。
 *
 * 用法：连接建立后逐个事件调 `accept()`；流结束时调 `finish()` 判断是否以
 * `end` / `error` 收尾。任何一次 `accept()` 返回 `ok: false`，该流即判为
 * **协议违规**（`30015`），调用方应关闭连接并按失败处理。
 */
export class StreamProtocolValidator {
  /** 当前状态。 */
  private state: ValidatorState = "expect_start";

  /** 最近一条 `delta` 的 `seq`（`null` 表示尚未收到过 `delta`）。 */
  private lastSeq: number | null = null;

  /** 收尾事件的类型（`end` / `error`），用于违规原因描述。 */
  private terminalEvent: StreamEventType | null = null;

  constructor(private readonly capability: string) {}

  /** 是否已经以 `end` / `error` 收尾。 */
  get terminated(): boolean {
    return this.state === "terminated";
  }

  /** 最近一条 `delta` 的 `seq`（供调用记录使用）。 */
  get lastDeltaSeq(): number | null {
    return this.lastSeq;
  }

  /**
   * 把一条违规判定翻译成平台侧的 `30015` 错误。
   *
   * `capability` 由校验器自己持有——出错的能力名是校验器的上下文，
   * 不该让每个调用点重复传一遍（传错了就成了另一条流的责任）。
   */
  toPlatformError(verdict: Extract<StreamProtocolVerdict, { ok: false }>): PlatformError {
    return streamProtocolViolation(this.capability, verdict);
  }

  /**
   * 校验并接收一个事件。
   *
   * @returns `ok: true` 表示该事件合法；`ok: false` 表示协议违规。
   */
  accept(input: StreamEventInput): StreamProtocolVerdict {
    const data = input.data ?? {};

    // 1. 收尾之后不得再有事件。
    if (this.state === "terminated") {
      return {
        ok: false,
        reason: `stream already terminated by ${this.terminalEvent ?? "terminal"} event`,
      };
    }

    // 2. 标识字段：§3.1「所有事件都必须携带 trace_id 与 span_id」。
    if (!isNonEmptyString(data["trace_id"])) {
      return { ok: false, reason: "event missing trace_id" };
    }
    if (!isNonEmptyString(data["span_id"])) {
      return { ok: false, reason: "event missing span_id" };
    }

    // 3. 事件类型必须是已知类型。
    if (!isKnownEventType(input.event)) {
      return { ok: false, reason: `unknown stream event type: ${input.event}` };
    }
    const eventType: StreamEventType = input.event;

    // 4. 序列状态机。
    if (this.state === "expect_start") {
      if (eventType !== "start") {
        return { ok: false, reason: `first stream event must be start, got ${eventType}` };
      }
      this.state = "streaming";
      return { ok: true };
    }

    // I-S3：start 之后不得再次出现 start。
    if (eventType === "start") {
      return { ok: false, reason: "duplicate start event" };
    }

    if (eventType === "delta") {
      return this.acceptDelta(data);
    }

    if (eventType === "error") {
      // §3：`error` 必填 `code` 与 `message`——缺任一就无法判断流为何终止。
      if (typeof data["code"] !== "number") {
        return { ok: false, reason: "error event missing code" };
      }
      if (!isNonEmptyString(data["message"])) {
        return { ok: false, reason: "error event missing message" };
      }
    }

    // ping / end / error：不携带 seq，也不参与 seq 计数（I-S4）。
    if (eventType === "end" || eventType === "error") {
      this.state = "terminated";
      this.terminalEvent = eventType;
    }
    return { ok: true };
  }

  /**
   * 流结束时的收尾检查。
   *
   * 连接在收尾事件前断开即为**断流**（I-S2），应按 `30015` 处理。
   */
  finish(): StreamProtocolVerdict {
    if (this.state === "terminated") {
      return { ok: true };
    }
    if (this.state === "expect_start") {
      return { ok: false, reason: "stream closed before start event" };
    }
    return { ok: false, reason: "stream ended without terminal event (end or error)" };
  }

  /** `delta` 事件的 `seq` 判定。 */
  private acceptDelta(data: Record<string, unknown>): StreamProtocolVerdict {
    const raw = data["seq"];

    if (raw === undefined || raw === null) {
      // §4：缺失 seq 视为断流，reason 固定为 `delta event missing seq`，
      // `actual_seq` 为 `null`。
      return { ok: false, reason: "delta event missing seq", actual_seq: null };
    }

    if (typeof raw !== "number" || !Number.isInteger(raw)) {
      return { ok: false, reason: "delta event seq is not an integer", actual_seq: null };
    }

    // §3：`delta` 必填 `content`——没有内容的增量对客户端没有意义。
    if (!isNonEmptyString(data["content"])) {
      return { ok: false, reason: "delta event missing content" };
    }

    if (this.lastSeq !== null && raw <= this.lastSeq) {
      // §4：重复或回退都违规。`expected_seq` 是"平台期望收到的下一个 seq"，
      // 即上一条 `seq + 1`；跳号本身是允许的，所以这是最小可接受值而非唯一合法值。
      return {
        ok: false,
        reason: "seq not monotonically increasing",
        expected_seq: this.lastSeq + 1,
        actual_seq: raw,
      };
    }

    // 首条 delta 建立期望基线（§4「平台按收到的首个 seq 建立期望基线」）。
    this.lastSeq = raw;

    return { ok: true };
  }
}

/**
 * 把协议违规判定翻译成平台侧错误包络里的 `30015`。
 *
 * `details` 结构遵循 `docs/contracts/stream-async.md` §4：
 * `capability` / `reason` 必填，`expected_seq` / `actual_seq` 仅在序列类违规时出现。
 */
export function streamProtocolViolation(
  capability: string,
  verdict: Extract<StreamProtocolVerdict, { ok: false }>,
): PlatformError {
  const details: Record<string, unknown> = {
    capability,
    reason: verdict.reason,
  };
  if (verdict.expected_seq !== undefined) {
    details["expected_seq"] = verdict.expected_seq;
  }
  if (verdict.actual_seq !== undefined) {
    details["actual_seq"] = verdict.actual_seq;
  }
  return new PlatformError(ERROR_CODES.STREAM_PROTOCOL_VIOLATION, "流式协议违规", details);
}

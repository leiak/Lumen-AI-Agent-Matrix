/**
 * SSE（Server-Sent Events）字节流解析。
 *
 * 契约依据：[stream-async.md §3](../../../../docs/contracts/stream-async.md)
 * （事件序列与帧格式）。
 *
 * ## 为什么单独抽一个模块
 *
 * 有**两个**出站流式客户端要解析 SSE：
 *   - `HttpOutboundAgentClient` —— 平台 → 智能体（`native` 模式）；
 *   - `AdapterRuntimeClient` —— 平台 → 适配器宿主（`adapted` 模式）。
 *
 * 帧格式只有一份规定（stream-async §3）。抄两遍 SSE 解析器，
 * 迟早会出现"直调能收帧、适配收不到帧"这类不对称，而且**不会编译报错**。
 * 所以解析器只有这一份，两个客户端都从这里取。
 *
 * ## 为什么解析器**不抛**协议错误
 *
 * `data` 不是合法 JSON 时**抛错**——由调用方翻译成 `30015`
 * （协议违规），而不是悄悄塞一个空对象给客户端。
 */

import type { OutboundStreamEvent } from "../application/outbound-agent.client";

/** 字节流的最小结构（只依赖 `getReader`，不绑定具体实现）。 */
export interface ByteStreamReaderLike {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  releaseLock(): void;
}

/** 字节流的最小结构。 */
export interface ByteStreamLike {
  getReader(): ByteStreamReaderLike;
}

/** 一帧 SSE 事件（解析中的中间态）。 */
interface SseFrame {
  event: string;
  data: string[];
}

/**
 * 解析 SSE 字节流。
 *
 * 遵循 SSE 的行规则：
 *   - 空行 = 事件边界（`data` 非空才派发）；
 *   - 以 `:` 开头的行是注释，忽略；
 *   - `data:` 的多行用 `\n` 连接；
 *   - `event:` 给出事件名（缺省 `message`）。
 */
export async function* parseSse(body: ByteStreamLike): AsyncGenerator<OutboundStreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let frame: SseFrame = { event: "", data: [] };

  const dispatch = (): OutboundStreamEvent | null => {
    if (frame.data.length === 0) {
      frame = { event: "", data: [] };
      return null;
    }
    const payload = frame.data.join("\n");
    const name = frame.event === "" ? "message" : frame.event;
    frame = { event: "", data: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new Error(`stream frame data is not valid JSON: ${name}`);
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`stream frame data is not a JSON object: ${name}`);
    }
    return { event: name, data: parsed as Record<string, unknown> };
  };

  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      buffer += decoder.decode(chunk.value ?? new Uint8Array(), { stream: true });

      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const raw = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;

        if (line === "") {
          const event = dispatch();
          if (event !== null) {
            yield event;
          }
        } else if (!line.startsWith(":")) {
          const separator = line.indexOf(":");
          const field = separator < 0 ? line : line.slice(0, separator);
          let value = separator < 0 ? "" : line.slice(separator + 1);
          if (value.startsWith(" ")) {
            value = value.slice(1);
          }
          if (field === "event") {
            frame.event = value;
          } else if (field === "data") {
            frame.data.push(value);
          }
          // `id:` / `retry:` 对本契约无意义，忽略。
        }

        newlineIndex = buffer.indexOf("\n");
      }
    }

    // 末尾若还有未以空行收尾的内容，按 SSE 规则在流结束时派发一次。
    const tail = dispatch();
    if (tail !== null) {
      yield tail;
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * 字节流 → 文本行 的读取器（SSE 与 NDJSON 共用）。
 *
 * ## 为什么不能 `stream.text()` 之后再切行
 *
 * 一次性读完会把整段响应装进内存；流式适配的要点恰恰是**边到边转**——
 * 上游吐一块就转一个 `delta` 发出去。读完再切行等于把流式退化成一次性，
 * 而且首字节延迟会叠加到"全部收完"那一刻。
 *
 * ## 为什么用 `TextDecoder` 的流式模式
 *
 * 一个 UTF-8 字符可能横跨两个 chunk。`TextDecoder.decode(chunk, { stream: true })`
 * 会自己处理跨 chunk 的半个字符——手写 `Buffer` 拼接再 `toString` 也行，
 * 但容易在解码器状态上出错，而且每个 chunk 都要复制一遍缓冲。
 */

/** 从字节流中逐行读出文本（按 `\n` 切分，丢弃行尾 `\r`）。 */
export async function* readLines(stream: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
        buffer = buffer.slice(newlineIndex + 1);
        yield line;
        newlineIndex = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    const tail = buffer.replace(/\r$/, "");
    if (tail !== "") {
      yield tail;
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * 解析 SSE 的 `data:` 负载。
 *
 * 返回 `undefined` 表示这一行**不是** SSE 数据行（注释行、空行、
 * 未知字段行），调用方应当**跳过**而不是报错——
 * 上游 SSE 里出现 `event:` / `id:` / `retry:` 行是合法的。
 */
export function parseSseData(line: string): string | undefined {
  if (!line.startsWith("data:")) {
    return undefined;
  }
  const payload = line.slice("data:".length).replace(/^ /, "");
  return payload;
}

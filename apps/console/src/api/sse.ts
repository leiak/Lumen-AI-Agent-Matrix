/**
 * SSE（Server-Sent Events）帧解析。
 *
 * 真源：`docs/contracts/openapi.yaml` 的 `streamEvents`（`text/event-stream`）
 * 与 `docs/platform/console-views.md` §15.2。
 *
 * ## 为什么自己写而不用 `EventSource`
 *
 * 平台的认证方式是 `Authorization: Bearer <JWT>` 请求头
 * （`docs/security/auth-security.md` §4），而浏览器原生 `EventSource`
 * **不支持自定义请求头**——它只能带 cookie。要么把令牌塞进 URL（会进日志、
 * 进浏览器历史，违反 SC-11 的"secret_ref 不落日志"精神），要么用 `fetch`
 * 自己读流。这里选后者：令牌只出现在请求头里。
 *
 * ## 解析规则（SSE 标准）
 *
 * - 帧以**空行**分隔；
 * - `field: value`，冒号后的**第一个空格**要去掉；
 * - `data` 可以有多行，解析时用 `\n` 拼回；
 * - 以 `:` 开头的行是**注释**（心跳），忽略；
 * - 没有 `data` 的空行**不产生**帧。
 */

/** 一个已解析的 SSE 帧。 */
export interface SseFrame {
  /** `event:` 字段；缺省时为 `message`。 */
  readonly event: string;
  /** `data:` 各行用 `\n` 拼接的结果。 */
  readonly data: string;
  /** `id:` 字段（`Last-Event-ID` 续传用）。 */
  readonly id?: string;
}

export interface SseParser {
  /** 喂入一段文本，返回本次**完整**的帧。 */
  push(chunk: string): SseFrame[];
  /** 流结束时冲刷残余内容。 */
  flush(): SseFrame[];
}

/**
 * 创建一个增量解析器。
 *
 * 解析器是**有状态**的：网络分片会把一帧切成几段，
 * 因此调用方必须保留同一个解析器实例。
 */
export function createSseParser(): SseParser {
  let buffer = "";
  let eventName = "";
  let dataLines: string[] = [];
  let lastEventId: string | undefined;

  const dispatch = (frames: SseFrame[]): void => {
    if (dataLines.length === 0) {
      // 空帧（只有心跳注释）不产生事件，但要清掉事件名，
      // 否则下一个帧会继承上一个帧的 `event:`。
      eventName = "";
      return;
    }
    frames.push({
      event: eventName === "" ? "message" : eventName,
      data: dataLines.join("\n"),
      ...(lastEventId === undefined ? {} : { id: lastEventId }),
    });
    eventName = "";
    dataLines = [];
  };

  const consumeLine = (rawLine: string, frames: SseFrame[]): void => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") {
      dispatch(frames);
      return;
    }
    if (line.startsWith(":")) {
      // 注释 / 心跳。
      return;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    if (field === "event") {
      eventName = value;
    } else if (field === "data") {
      dataLines.push(value);
    } else if (field === "id") {
      lastEventId = value;
    }
    // `retry:` 字段对本页无意义，忽略。
  };

  return {
    push(chunk: string): SseFrame[] {
      const frames: SseFrame[] = [];
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        consumeLine(line, frames);
        index = buffer.indexOf("\n");
      }
      return frames;
    },
    flush(): SseFrame[] {
      const frames: SseFrame[] = [];
      if (buffer !== "") {
        const line = buffer;
        buffer = "";
        consumeLine(line, frames);
      }
      dispatch(frames);
      return frames;
    },
  };
}

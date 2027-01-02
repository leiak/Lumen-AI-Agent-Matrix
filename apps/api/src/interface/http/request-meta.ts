/**
 * 请求元信息：`trace_id` / `request_id` / `traceparent`。
 *
 * ## 三者是什么关系（C-09 / SQ-02）
 *
 * | 标识              | 角色                             | 谁生成         |
 * | ----------------- | -------------------------------- | -------------- |
 * | W3C `traceparent` | **链路传播的唯一权威**           | 上游或平台     |
 * | `trace_id`        | 平台侧**排障主键**（`tr_<ULID>`） | 平台           |
 * | `request_id`      | 单次请求标识（`req_<ULID>`）      | 平台           |
 *
 * ## 为什么"镜像"是**逐位可逆**的
 *
 * ULID 恰好是 **128 bit**（48 位毫秒时间戳 + 80 位随机数），
 * W3C trace-id 也恰好是 **128 bit**（16 字节）。两者位宽相同，于是：
 *
 * ```text
 * trace_id  = tr_<26 位 Crockford Base32>     ← ULID，16 字节
 * traceparent 的 trace-id = 同一 16 字节的十六进制
 * ```
 *
 * 平台**自己生成** `traceparent` 时就是这么构造的，因此二者互为镜像、
 * 可以互相还原——这不是一句口号，而是可以写单测断言的事实。
 *
 * ## 外部带入 `traceparent` 时怎么办
 *
 * W3C 规范要求下游**不得改写**上游的 trace-id，所以外部带来的 `traceparent`
 * 必须原样沿用。但外部的 trace-id 是对方的随机 128 bit，**没有** ULID 的
 * 48 位时间戳前缀，反解出来的 `tr_…` 只是一串合法 base32、时间戳部分是垃圾。
 *
 * 这种情况平台的处理是：
 *
 *   ① 照常生成自己的 `trace_id`（排障主键必须由平台掌握，且格式可控）；
 *   ② 把**入站** `traceparent` 原样交给下游，链路不断；
 *   ③ 二者的关联靠 **trace 上下文**（OTel span 属性）承载，**不靠字符串相等**。
 *
 * 换句话说："镜像"是平台自己生成的 `traceparent` 的性质；
 * 对外部 traceparent，平台维护的是**一对**标识而不是**一个**。
 */

import { randomBytes } from "node:crypto";
import { newId } from "@agentvisor/protocol";

/** Crockford Base32 字母表（与 `packages/protocol/src/ids.ts` 同源）。 */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** W3C Trace Context 的 `traceparent` 格式：`00-<32 hex>-<16 hex>-<2 hex>`。 */
const TRACEPARENT_PATTERN = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

/** ULID 的 ULID 部分长度。 */
const ULID_LENGTH = 26;

/** 一次请求的元信息。 */
export interface RequestMeta {
  /** 平台排障主键：`tr_<ULID26>`。 */
  readonly trace_id: string;
  /** 请求标识：`req_<ULID26>`。 */
  readonly request_id: string;
  /** 要向下游传播的 W3C traceparent（**已生成或已沿用**）。 */
  readonly traceparent: string;
  /** true = 这次的 traceparent 来自入站请求（沿用），false = 平台自己生成。 */
  readonly inherited_traceparent: boolean;
  /**
   * **网关入站时刻**（Unix 毫秒）——请求进入平台网关的那一瞬间。
   *
   * 它是 **M2-2「平台路由开销 p99 < 50ms」**的测量起点（C-152 / OI-11）：
   * 平台在把请求**转发给智能体之前**取一次时刻，两者相减即"网关入站 → 转发出去"
   * 的差值。这个窗口**不含**智能体自身耗时。
   *
   * **必填**（不像 `traceparent` 那样可选）：本结构只由 HTTP 中间件构造，
   * 而 HTTP 入站**一定**有一个入站时刻。内部发起（无入站请求）的路径**不走**本结构。
   */
  readonly received_at_ms: number;
}

/**
 * 解析入站 `traceparent`。
 *
 * 格式非法时返回 `undefined`（**丢弃**而不是报错）——这是 W3C 规范的要求：
 * 非法 traceparent 必须被丢弃并重新生成，否则一个坏头就能把整条链路带歪。
 */
export function parseTraceparent(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return TRACEPARENT_PATTERN.test(trimmed) ? trimmed : undefined;
}

/**
 * 把 ULID 的 26 位 base32 还原成 16 字节。
 *
 * ULID 的 26 位共 130 bit，其中**高 128 位**是有效载荷（低 2 位是补零），
 * 所以这里消费掉前 128 位、丢弃末尾 2 位。
 */
export function ulidToBytes(ulid: string): Uint8Array {
  if (ulid.length !== ULID_LENGTH) {
    throw new Error(`ULID 必须是 ${ULID_LENGTH} 位，收到 ${ulid.length} 位。`);
  }
  const bytes = new Uint8Array(16);
  let value = 0;
  let bits = 0;
  let index = 0;
  for (const char of ulid) {
    const digit = CROCKFORD.indexOf(char);
    if (digit < 0) {
      throw new Error(`ULID 含非法字符「${char}」。`);
    }
    value = (value << 5) | digit;
    bits += 5;
    while (bits >= 8 && index < bytes.length) {
      bytes[index] = (value >>> (bits - 8)) & 0xff;
      index += 1;
      bits -= 8;
    }
  }
  return bytes;
}

/**
 * 由平台的 `trace_id` 构造 W3C `traceparent`。
 *
 * trace-id 字段 = ULID 的 16 字节十六进制；span-id 随机生成 8 字节；
 * flags 固定 `01`（sampled）。
 */
export function buildTraceparent(traceId: string): string {
  const ulid = traceId.startsWith("tr_") ? traceId.slice(3) : traceId;
  const traceHex = Buffer.from(ulidToBytes(ulid)).toString("hex");
  const spanHex = randomBytes(8).toString("hex");
  return `00-${traceHex}-${spanHex}-01`;
}

/**
 * 构造请求元信息。
 *
 * 入站 `traceparent` 合法则**沿用**（并标记 `inherited_traceparent = true`），
 * 否则由平台生成一个新的（trace-id 与平台自己的 `trace_id` 逐位对应）。
 *
 * @param now 时钟（Unix 毫秒）；测试可注入。缺省用 `Date.now()`。
 */
export function buildRequestMeta(
  headers: Record<string, string | string[] | undefined>,
  now: () => number = () => Date.now(),
): RequestMeta {
  // **入站时刻必须最先取**：它是"网关入站"这个窗口的起点，
  // 越晚取越会把平台自己的处理时间**排除**在窗口之外。
  const receivedAtMs = now();
  const traceId = newId("trace");
  const requestId = newId("request");
  const inherited = parseTraceparent(headerValue(headers, "traceparent"));
  return {
    trace_id: traceId,
    request_id: requestId,
    traceparent: inherited ?? buildTraceparent(traceId),
    inherited_traceparent: inherited !== undefined,
    received_at_ms: receivedAtMs,
  };
}

/**
 * 取请求头（大小写不敏感）。
 *
 * Node/Express 会把入站头名规范成小写，但**测试桩、上游代理转发、
 * 部分网关重写**都可能送来非小写键名——所以这里做真正的键名无关查找：
 *
 *   ① 快路径：精确匹配 → 全小写匹配（覆盖绝大多数情况）；
 *   ② 兜底：逐个键做小写比较（头数量是个位数，线性扫描足够）。
 *
 * 兜底路径只在快路径落空时才走，正常请求的开销可以忽略。
 */
export function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const direct = headers[name] ?? headers[name.toLowerCase()];
  const fastPath = pickHeaderValue(direct);
  if (fastPath !== undefined) {
    return fastPath;
  }

  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) {
      const picked = pickHeaderValue(value);
      if (picked !== undefined) {
        return picked;
      }
    }
  }
  return undefined;
}

/** 从一个头值里取字符串（数组取第一项）。 */
function pickHeaderValue(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value[0];
  }
  return undefined;
}

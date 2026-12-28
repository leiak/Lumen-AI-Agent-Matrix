/**
 * 智能体上报事件的**幂等键**构造。
 *
 * **契约依据**：`docs/platform/audit-events.md` 规则 **A-27**
 * （`dedupe_key = "<event_type>:<aggregate_type>:<aggregate_id>:<discriminator>"`）
 * 与规则 **A-28**（同一动作 + 同一判别串不得产生第二条记录）。
 *
 * 本文件属于 `application` 层：纯函数，不含 SQL、不含 NestJS 装饰器（ES-10 / ES-11）。
 *
 * ## 判别串的第三种形态：`rep:<指纹>`
 *
 * A-27 原本只给了两种判别串：
 *
 *   - `to:<new_state>` —— 状态变更；
 *   - `cmd:<command_id>` —— 命令类。
 *
 * 智能体上报走的是**第三种**语义："这次上报本身就是一个事件，没有外部命令 id，
 * 也没有状态迁移"。所以判别串取上报内容的**指纹**：
 *
 * ```
 * dedupe_key = "<event_type>:<aggregate_type>:<aggregate_id>:rep:<sha256前32位>"
 * ```
 *
 * 指纹只覆盖**客户端提交的字段**（`event_type` / 客户端给的 `occurred_at` / `payload`），
 * 不覆盖服务端补的时间戳——否则每次重试都会算出不同的指纹，幂等就失效了。
 *
 * ## 为什么指纹要**规范化**后再哈希
 *
 * 直接对 `JSON.stringify(payload)` 取哈希，会让**键序不同**的两个等价载荷
 * 得到不同的指纹：`{"a":1,"b":2}` 与 `{"b":2,"a":1}` 明明是同一件事，
 * 却会被当成两次不同的上报——于是"重试"变成"上报了两次"。
 * 所以这里用 `@agentvisor/protocol` 的 `canonicalJson`（键按码点序排序）。
 *
 * ## 指纹截断到 32 位十六进制
 *
 * 完整 SHA-256 是 64 位十六进制，塞进 `dedupe_key` 太长；截断到 128 位
 * 仍然远低于生日碰撞的可观测区间（同一智能体同一类型的事件量级在 10⁶ 以内）。
 */

import { createHash } from "node:crypto";
import { canonicalJson } from "@agentvisor/protocol";

/**
 * 幂等键的分隔符。
 *
 * **必须是 `:`** —— A-27 规定的四段格式用的就是冒号，`worker-alert` 也一直用冒号。
 * 配置写入那侧历史上用的是 `|`，属于实现与契约漂移，已在 **C-145** 统一为 `:`。
 */
export const DEDUPE_SEPARATOR = ":";

/** 智能体上报事件的判别串前缀（`rep:` = reported）。 */
export const REPORTED_DISCRIMINATOR_PREFIX = "rep";

/** 指纹的十六进制长度（截断到 128 位）。 */
const FINGERPRINT_HEX_LENGTH = 32;

/** 计算上报内容的指纹。 */
export function buildEventFingerprint(input: {
  readonly event_type: string;
  /** 客户端**提交**的 `occurred_at`；没提交就是 `undefined`（不是服务端补的那个）。 */
  readonly occurred_at?: string;
  readonly payload: Record<string, unknown>;
}): string {
  const canonical = canonicalJson({
    event_type: input.event_type,
    occurred_at: input.occurred_at ?? null,
    payload: input.payload,
  });
  return createHash("sha256")
    .update(canonical, "utf8")
    .digest("hex")
    .slice(0, FINGERPRINT_HEX_LENGTH);
}

/**
 * 构造智能体上报事件的幂等键（A-27 的四段格式）。
 *
 * ```
 * dedupe_key = "<event_type>:<aggregate_type>:<aggregate_id>:rep:<指纹>"
 * ```
 */
export function buildReportedEventDedupeKey(input: {
  readonly event_type: string;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly occurred_at?: string;
  readonly payload: Record<string, unknown>;
}): string {
  const fingerprint = buildEventFingerprint(input);
  return [
    input.event_type,
    input.aggregate_type,
    input.aggregate_id,
    `${REPORTED_DISCRIMINATOR_PREFIX}:${fingerprint}`,
  ].join(DEDUPE_SEPARATOR);
}

/**
 * 请求头读取。
 *
 * 契约依据：`docs/contracts/api-index.md` §8.1。
 *
 * | 头                | 必需性                     | 说明                                            |
 * | ----------------- | -------------------------- | ----------------------------------------------- |
 * | `Authorization`   | User 主体必需              | `Bearer <JWT>`                                  |
 * | `X-Agent-Key`     | Agent / Bootstrap 主体必需 | 与 `Authorization` **互斥**（同时出现 → `40002`）|
 * | `Idempotency-Key` | 可选                       | 仅 `registerAgent` / `invokeAgent` 生效，≤128 字符|
 * | `traceparent`     | 可选                       | W3C Trace Context，链路传播的唯一权威          |
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import { headerValue } from "./request-meta";

/** `Idempotency-Key` 的长度上限（api-index §8.1）。 */
export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;

/** 读取 `Authorization: Bearer <jwt>` 里的令牌部分。 */
export function readBearerToken(
  headers: Record<string, string | string[] | undefined>,
): string | undefined {
  const raw = headerValue(headers, "authorization");
  if (raw === undefined) {
    return undefined;
  }
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match?.[1];
}

/**
 * 读取 `Idempotency-Key`。
 *
 * 超长直接判 `10001 INVALID_PARAM`（400）——幂等键要落库成索引列，
 * 放任超长等于允许往索引里塞无界长度的字符串。
 */
export function readIdempotencyKey(
  headers: Record<string, string | string[] | undefined>,
): string | undefined {
  const raw = headerValue(headers, "idempotency-key");
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (trimmed.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "Idempotency-Key 超长", {
      field: "Idempotency-Key",
      reason: `长度不得超过 ${IDEMPOTENCY_KEY_MAX_LENGTH} 字符`,
    });
  }
  return trimmed;
}

/** 读取 `X-Agent-Key`。 */
export function readAgentKey(
  headers: Record<string, string | string[] | undefined>,
): string | undefined {
  const raw = headerValue(headers, "x-agent-key");
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

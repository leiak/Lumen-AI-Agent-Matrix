/**
 * `@agentvisor/logger` —— 结构化日志与**脱敏**。
 *
 * 脱敏是硬要求（`docs/security/data-retention-and-masking.md`）：
 * 日志里**不允许**出现凭证明文、令牌、Authorization 头。
 */

import { pino, type Logger } from "pino";

/** 命中即被替换为 `[REDACTED]` 的键名（大小写不敏感）。 */
export const SENSITIVE_KEYS: readonly string[] = [
  "password",
  "secret",
  "secret_ref",
  "token",
  "access_token",
  "refresh_token",
  "api_key",
  "apikey",
  "authorization",
  "private_key",
  "credential",
  "ciphertext",
];

export const REDACTED = "[REDACTED]";

function isSensitive(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_KEYS.some((candidate) => lower === candidate || lower.includes(candidate));
}

/** 递归脱敏任意对象（数组与嵌套对象一并处理）。 */
export function redact<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (Array.isArray(value)) {
    const list = value as unknown[];
    if (seen.has(list)) return value;
    seen.add(list);
    return list.map((item) => redact<unknown>(item, seen)) as unknown as T;
  }
  if (typeof value === "object" && value !== null) {
    if (seen.has(value)) return value;
    seen.add(value);
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = isSensitive(key) ? REDACTED : redact<unknown>(item, seen);
    }
    return output as unknown as T;
  }
  return value;
}

export interface LoggerOptions {
  readonly level?: string;
  readonly service?: string;
  /** 输出目标（测试用；默认写 stdout）。 */
  readonly destination?: NodeJS.WritableStream;
}

/** 创建结构化 logger。 */
export function createLogger(options: LoggerOptions = {}): Logger {
  return pino(
    {
      level: options.level ?? "info",
      base: options.service ? { service: options.service } : undefined,
      formatters: {
        level(label: string): { level: string } {
          return { level: label };
        },
      },
      hooks: {
        logMethod(args: unknown[], method: (...a: unknown[]) => void): void {
          const redacted: unknown[] = args.map((arg) => redact<unknown>(arg));
          method.apply(this, redacted);
        },
      },
    },
    options.destination,
  );
}

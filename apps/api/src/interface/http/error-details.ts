/**
 * 错误包络 `details` 的脱敏。
 *
 * ## 与审计脱敏的**区别**（不要混用）
 *
 * | 场景            | 脱敏函数               | 命中范围                                             |
 * | --------------- | ---------------------- | ---------------------------------------------------- |
 * | `audit_events`  | `sanitizeAuditDetail`  | 宽：连 `key_hash` / `key_lookup` / `key_prefix` 都整体删除 |
 * | 错误包络 details | 本文件 `sanitizeErrorDetails` | 窄：只删**真·明文秘密**                        |
 *
 * 为什么错误包络不能直接复用审计那套：审计详情是**落库**的，凭证指纹留着就是
 * 留着反查材料；而错误包络是**回给调用方**的，里面必须带上契约要求的定位字段——
 * `10010` 的 `details.idempotency_key` 就是**必填**字段（error-codes.yaml）。
 *
 * 审计那套按子串匹配 `"key"`，会把 `idempotency_key` 一起删掉，
 * 于是错误包络就**违反了自己的契约**。所以这里用**精确清单**而不是子串。
 *
 * ## 依据
 *
 * - ES-61：禁止在日志、错误包络 `details`、审计事件中输出密钥**明文**；
 * - ADR-0006 §29：凭证**哈希**不入日志、不入审计详情。
 */

/** 命中即整体删除的键名（小写精确匹配 + 少量明确的子串）。 */
const SECRET_DETAIL_KEYS: readonly string[] = [
  "plaintext",
  "secret",
  "password",
  "passwd",
  "token",
  "ciphertext",
  "key_hash",
  "key_lookup",
  "authorization",
  "api_key",
  "private_key",
  "access_key",
  "secret_key",
];

/** 判断一个键名是否命中敏感清单。 */
export function isSecretDetailKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SECRET_DETAIL_KEYS.some((candidate) => lower === candidate || lower.includes(candidate));
}

/**
 * 剔除错误 `details` 里的敏感字段。
 *
 * 与审计脱敏一样，命中即**整体删除**（不是打码）：打码后的 `"ak_***"`
 * 仍然是一个可被人工比对的凭证前缀。
 *
 * 嵌套对象与数组一并处理。
 */
export function sanitizeErrorDetails(details: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (isSecretDetailKey(key)) {
      continue;
    }
    out[key] = sanitizeValue(value);
  }
  return out;
}

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    return sanitizeErrorDetails(value as Record<string, unknown>);
  }
  return value;
}

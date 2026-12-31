/**
 * 审计写入端口 + **详情脱敏**。
 *
 * ADR-0006 §29：**凭证哈希不入日志、不入审计详情**。
 * `audit_events.detail` 是 JSONB，写进去就等于落库——所以脱敏必须发生在
 * **写入之前**，而不是"读出来的时候再看"。
 *
 * 因此这里把脱敏做成一个**纯函数**（可单测、不依赖数据库），
 * 由所有审计写入路径统一调用。
 */

/** 需要从审计详情中剔除的键名（小写匹配，`key_hash` / `ciphertext` / 明文密钥…）。 */
const SENSITIVE_DETAIL_KEYS = [
  "key",
  "key_hash",
  "key_lookup",
  "plaintext",
  "secret",
  "secret_ref",
  "ciphertext",
  "token",
  "password",
] as const;

/**
 * 敏感词命中后仍然**放行**的精确键名。
 *
 * `key_prefix` 是唯一的一个：`docs/platform/audit-events.md` §6 明确允许
 * `credential.*` 动作的 detail 写 `key_prefix`（A-14 / ES-61 也只允许
 * `key_prefix` 或引用 ID）。前缀段只有 4 位十六进制、只用于展示与人工比对，
 * **不是**可反查的稳定指纹——真正的指纹是 `key_hash` / `key_lookup`，它们照删。
 *
 * 放行只对**精确匹配**生效：`api_key` / `my_key` 这类仍然按敏感词删除。
 */
const ALLOWED_DETAIL_KEYS: readonly string[] = ["key_prefix"];

/** 判断一个键名是否敏感。 */
function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (ALLOWED_DETAIL_KEYS.includes(lower)) {
    return false;
  }
  return SENSITIVE_DETAIL_KEYS.some(
    (candidate) => lower === candidate || lower.includes(candidate),
  );
}

/**
 * 剔除审计详情里的敏感字段。
 *
 * 命中即**整体删除该键**（不是打码）——`key_hash` 就算打了码也仍是凭据的
 * 稳定指纹，保留它等于留下反查材料。
 *
 * 嵌套对象与数组一并处理。
 */
export function sanitizeAuditDetail(detail: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(detail)) {
    if (isSensitiveKey(key)) {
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
    return sanitizeAuditDetail(value as Record<string, unknown>);
  }
  return value;
}

/**
 * `AuditSink` 的注入令牌。
 *
 * `AuditSink` 是**接口**——TypeScript 的 `import type` 会被擦除，
 * 反射元数据里只剩 `Object`，NestJS 拿它当令牌会失败。
 * 因此凡是要注入审计写入端口的地方（Guard 等），一律用这个**字符串令牌**，
 * 再由基础设施模块 `useExisting` 到 `PostgresAuditSink`。
 *
 * 与 `PROJECT_REPOSITORY`（`application/projects/project.repository.ts`）同一套办法。
 */
export const AUDIT_SINK = "AGENTVISOR_AUDIT_SINK";

/** 一条审计事件。 */
export interface AuditEvent {
  /** 动作名（如 `agent.register`、`credential.create`）。 */
  readonly action: string;
  /** 资源类型（如 `agent`、`credential`）。 */
  readonly resource_type: string;
  readonly resource_id: string | undefined;
  /** 结构化详情；写入前会被 `sanitizeAuditDetail` 清洗。 */
  readonly detail?: Record<string, unknown>;
}

/** 审计写入端口。 */
export interface AuditSink {
  /** 记录一条审计事件。详情在落库前必须先脱敏。 */
  record(ctx: AuditActorContext, event: AuditEvent): Promise<void>;
}

/** 审计需要的最小上下文（不强制依赖完整的 `RequestContext`）。 */
export interface AuditActorContext {
  readonly tenant_id: string;
  readonly project_id: string;
  readonly subject: string;
  readonly principal_type: "user" | "agent" | "agent_bootstrap" | "internal" | "platform";
  readonly trace_id: string;
}

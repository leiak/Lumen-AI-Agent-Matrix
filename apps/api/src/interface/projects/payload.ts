/**
 * 项目 / 环境 / 成员三个切片的**请求体解析原语**。
 *
 * 契约依据：CT-31（入参校验必须发生在 Controller 层）、
 * `docs/contracts/openapi.yaml` 的 `ProjectCreate` / `ProjectUpdate` /
 * `EnvironmentCreate` / `MemberUpsert`。
 *
 * ## 为什么单独抽一个文件
 *
 * 三个控制器共用同一套"取字段、限长度、拒未知键"的原语。
 * 各写一份的结果一定是三份**慢慢分叉**的实现——某一处多限了 1 个字符、
 * 另一处忘了拒未知键，契约与行为之间的缝隙就是这么来的。
 *
 * 所以原语只有这一份，控制器只负责"用哪些字段"。
 *
 * ## 未知字段为什么要拒
 *
 * openapi 的这些 schema 都带 `additionalProperties: false`——
 * 契约**已经**声明了"多传字段是错误"，服务端就得真的拒。
 * 静默忽略更糟：调用方以为自己设了 `config`，实际那个配置从没生效。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

/** 抛 `10001 INVALID_PARAM`。 */
function invalid(field: string, reason: string): PlatformError {
  return new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 不合法`, { field, reason });
}

/** 请求体必须是 JSON 对象。 */
export function requireObjectBody(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw invalid("body", "请求体必须是 JSON 对象");
  }
  return body as Record<string, unknown>;
}

/** 取必填的非空字符串，并限制长度。 */
export function requireText(
  record: Record<string, unknown>,
  field: string,
  maxLength: number,
): string {
  const value = record[field];
  if (typeof value !== "string" || value.length === 0) {
    throw invalid(field, "必填字段缺失或类型不合法");
  }
  if (value.length > maxLength) {
    throw invalid(field, `长度不得超过 ${maxLength}`);
  }
  return value;
}

/** 取可选字符串，并限制长度。 */
export function optionalText(
  record: Record<string, unknown>,
  field: string,
  maxLength: number,
): string | undefined {
  const value = record[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw invalid(field, "类型不合法");
  }
  if (value.length > maxLength) {
    throw invalid(field, `长度不得超过 ${maxLength}`);
  }
  return value;
}

/** 取可选对象（JSONB 字段）。 */
export function optionalObject(
  record: Record<string, unknown>,
  field: string,
): Record<string, unknown> | undefined {
  const value = record[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw invalid(field, "类型不合法");
  }
  return value as Record<string, unknown>;
}

/** 取可选布尔值。 */
export function optionalBoolean(
  record: Record<string, unknown>,
  field: string,
): boolean | undefined {
  const value = record[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw invalid(field, "类型不合法");
  }
  return value;
}

/**
 * 从 `unknown` 里安全取值的小工具。
 *
 * ## 为什么需要它
 *
 * 请求体、Manifest、JSONB 字段全是 `unknown`。把它们当成对象用之前必须先
 * **收窄类型**——否则要么在运行期炸掉，要么更糟：
 *
 * ```ts
 * String(value)   // value 是对象时产出 "[object Object]"，静默落库
 * ```
 *
 * 与其拿到一个假的字符串，不如明确回落到默认值。这些助手把"收窄"这件事
 * 集中在一个地方，让所有调用点共享同一套语义。
 *
 * 这些函数是**纯函数**、无依赖，可以直接单测。
 */

/** 读取对象上的一级字段（非对象一律返回 `undefined`）。 */
export function prop(source: unknown, key: string): unknown {
  if (source === null || typeof source !== "object" || Array.isArray(source)) {
    return undefined;
  }
  return (source as Record<string, unknown>)[key];
}

/** 把值收窄成普通对象（非对象返回空对象）。 */
export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * 取字符串字段。
 *
 * **不能**写成 `String(value ?? "")`：`value` 是 `unknown`，一旦是对象，
 * `String()` 会把它串成 `"[object Object]"` 并静默落库。
 */
export function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

/** 取非空字符串字段；空串与非字符串都回落为 `undefined`。 */
export function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** 取字符串数组；非数组返回空数组，元素里的非字符串被丢弃。 */
export function stringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
}

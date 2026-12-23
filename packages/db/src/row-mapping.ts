/**
 * 行映射原语：把 PostgreSQL 的行值归一成契约里的 JSON 形状。
 *
 * ## 为什么这些函数值得存在
 *
 * PostgreSQL 的 `pg` 驱动在几个地方返回**"看起来不是它自己类型"**的值：
 *
 * | 列类型        | 驱动实际返回                       | 契约要的是        |
 * | ------------- | ---------------------------------- | ----------------- |
 * | `TIMESTAMPTZ` | `Date`（默认）——但 `pg.types` 可改 | ISO 字符串        |
 * | `NUMERIC`     | **`string`**（因为 JS `number` 精度不够） | `number`  |
 * | `BIGINT`      | **`string`**（同上）               | `number`          |
 *
 * 于是每个仓储都要写一遍"如果是 Date 就 `toISOString()`"和
 * "`metric_value` 是字符串就 `Number(...)`"的转换。
 * 每写一遍，就有一处可能**漏掉**——而漏掉的表现通常是 `null` 或 `undefined`
 * 悄悄进了响应体，而不是一个响亮的报错。
 *
 * ## 精度边界
 *
 * `NUMERIC` / `BIGINT` 归一成本包用 `number`，**在 `Number.MAX_SAFE_INTEGER`
 * 之内是精确的**。超出范围时 `Number()` 会丢精度。
 * 平台的金额、计数、指标值都不超过 2^53，所以这里不做 BigInt 处理；
 * 若将来出现需要精确的字段，应**单独立一条契约**说明它的序列化方式，
 * 而不是悄悄沿用本模块的行为。
 */

/** 数据库里可能出现的"时间戳"原始形状。 */
export type TimestampLike = Date | string;

/** 数据库里可能出现的"数值"原始形状（`NUMERIC` / `BIGINT` 走字符串通道）。 */
export type NumericLike = number | string | null;

/**
 * 把时间戳归一成 ISO 字符串。
 *
 * 已经是字符串时**原样返回**：驱动被配置成返回字符串时，它返回的已经是
 * ISO 形式，再走一遍 `new Date(...).toISOString()` 只会多一次解析和一个
 * 可能的时区偏移错误。
 */
export function toIsoString(value: TimestampLike): string {
  return value instanceof Date ? value.toISOString() : value;
}

/**
 * 把可能为空的时间戳归一成 ISO 字符串或 `undefined`。
 *
 * `null` → `undefined`（不是 `null`）——契约的可选字段用"缺省"表达，
 * 而不是"显式为空"；两者在 JSON 序列化后的差别是**键存在**与**键不存在**。
 */
export function toIsoOrUndefined(value: TimestampLike | null | undefined): string | undefined {
  return value === null || value === undefined ? undefined : toIsoString(value);
}

/**
 * 把数据库数值归一成 `number`。
 *
 * `null` / `undefined` → `null`（不是 `0`）：**"没有值"和"值为零"是两回事**，
 * 告警的 `metric_value` 就是这个区别——把缺失当成 0 会让"指标没上报"
 * 变成"指标等于 0"，进而触发一次不该发生的告警（R-46 查询失败 ≠ 条件不满足）。
 */
export function toNumberOrNull(value: NumericLike | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === "number" ? value : Number(value);
}

/**
 * 把数据库数值归一成 `number`，缺省为 `undefined`。
 *
 * 用于**可空**的数值字段（如告警实例的 `metric_value`）——
 * 领域记录里"没有值"用 `undefined` 表达，与本包其他可选字段一致。
 */
export function toNumberOrUndefined(value: NumericLike | undefined): number | undefined {
  const parsed = toNumberOrNull(value);
  return parsed === null ? undefined : parsed;
}

/**
 * 把可空字符串归一成 `string | undefined`。
 *
 * `""` **不**当作空——数据库里的空串是真实值（用户显式填的空串），
 * 与"没有填"（`NULL`）不同。
 */
export function toStringOrUndefined(value: string | null | undefined): string | undefined {
  return value === null || value === undefined ? undefined : value;
}

/**
 * 把布尔列归一成 `boolean`。
 *
 * PostgreSQL 的 `BOOLEAN` 驱动直接返回 `boolean`，但**可空**的布尔列
 * 会返回 `null`——三态在 TypeScript 里不能直接用 `Boolean(value)` 表达，
 * 因为 `Boolean(null)` 是 `false`，会把"未知"变成"否"。
 */
export function toBooleanOrNull(value: boolean | null | undefined): boolean | null {
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === "boolean" ? value : value === "t" || value === "true";
}

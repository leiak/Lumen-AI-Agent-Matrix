/**
 * 查询参数与请求体的**入参解析**原语。
 *
 * 契约依据：CT-31（入参校验必须发生在 Controller 层）、
 * `docs/contracts/openapi.yaml`（每个端点的 query / body 约束）。
 *
 * ## 为什么这些校验必须留在服务端
 *
 * OpenAPI 写清楚了"哪些取值合法"，但它**不会替服务端校验**——把越界值放进去，
 * SQL 会算出负数 OFFSET（PostgreSQL 直接报错），或者静默返回空列表；
 * 把非法枚举放进去，则会一路沉到数据库的 CHECK 约束，报出一个调用方看不懂的错。
 *
 * 契约说的是一回事、代码做的是另一回事时，错误会一路沉到运行期。
 * 所以这些原语把"不合法"拦在**用例之前**，统一用 `10001 INVALID_PARAM`
 * + `details.field` 说清楚**是哪个字段**不对。
 *
 * ## 未知字段为什么也要拒
 *
 * 静默忽略未知参数会制造一类很难查的 bug：调用方以为按 `status=active` 过滤了，
 * 实际拿到的是**未过滤**的全量列表——"结果多了一倍"比"请求被拒"难查得多。
 * 所以这里**拒绝**而不是忽略。
 *
 * 本模块是**纯函数**，不含 NestJS 装饰器，便于直接单测。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

/**
 * 取一个可选的字符串查询参数。
 *
 * 数组值（`?type=a&type=b`）也在这里被拒——本平台的过滤条件都是单值。
 */
export function optionalStringValue(raw: unknown, field: string): string | undefined {
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  if (typeof raw !== "string") {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 只能是单值`, {
      field,
      reason: "该参数只接受单个取值",
    });
  }
  return raw;
}

/**
 * 解析正整数型的查询参数。
 *
 * 缺失时用默认值；存在但不是正整数 → `10001`。
 * **不静默纠正**：把 `"abc"` 当成 1 处理，会让调用方以为自己看的是第 1 页，
 * 而实际请求的是别的页——错误会被藏起来。
 */
export function parsePositiveInt(
  raw: unknown,
  field: string,
  fallback: number,
  maximum?: number,
): number {
  if (raw === undefined || raw === null || raw === "") {
    return fallback;
  }
  if (typeof raw !== "string" && typeof raw !== "number") {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 必须是正整数`, {
      field,
      reason: "取值必须是大于等于 1 的整数",
    });
  }
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 必须是正整数`, {
      field,
      reason: "取值必须是大于等于 1 的整数",
    });
  }
  if (maximum !== undefined && value > maximum) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 超出上限`, {
      field,
      reason: `取值不得超过 ${maximum}`,
    });
  }
  return value;
}

/**
 * 解析枚举型查询参数。
 *
 * 取值不在闭集里 → `10001` + `details.field`，并把**允许的取值**列在
 * `details.reason` 里——调用方不需要去翻文档就知道该传什么。
 */
export function parseEnumValue<T extends string>(
  raw: unknown,
  field: string,
  allowed: readonly T[],
): T | undefined {
  const value = optionalStringValue(raw, field);
  if (value === undefined) {
    return undefined;
  }
  if (!allowed.includes(value as T)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 取值非法`, {
      field,
      reason: `取值必须是 ${allowed.join(" / ")} 之一`,
    });
  }
  return value as T;
}

/**
 * 解析**带下界**的整数型查询参数。
 *
 * `parsePositiveInt` 的下界是 1，但有些参数的合法区间比这窄——
 * 例如 `step_sec` 的 openapi 下界是 **10**：步长小于 10 秒的查询，
 * 采样点会密到把指标后端的扫描放大到没有意义（O-26 的限幅精神）。
 *
 * 这里**不做静默纠正**：把 `5` 抬成 `10` 会让调用方以为自己看的是
 * 10 秒粒度，而实际拿到的是别的粒度——所以越界一律拒。
 */
export function parseBoundedInt(
  raw: unknown,
  field: string,
  fallback: number,
  minimum: number,
  maximum?: number,
): number {
  const value = parsePositiveInt(raw, field, fallback, maximum);
  if (value < minimum) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 低于下限`, {
      field,
      reason: `取值不得小于 ${minimum}`,
    });
  }
  return value;
}

/**
 * 解析**必填**的枚举型查询参数。
 *
 * `parseEnumValue` 在参数缺失时返回 `undefined`（可选参数语义）。
 * 但契约上 `required: true` 的参数**必须**在这里被拒——
 * 缺失不是"用默认值"，是"调用方少传了一个必填项"。
 */
export function requireEnumValue<T extends string>(
  raw: unknown,
  field: string,
  allowed: readonly T[],
): T {
  const value = parseEnumValue(raw, field, allowed);
  if (value === undefined) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 必填`, {
      field,
      reason: `该参数必填，取值必须是 ${allowed.join(" / ")} 之一`,
    });
  }
  return value;
}

/**
 * 解析**必填**的 ISO 8601 时间戳型查询参数。
 *
 * 同 `requireEnumValue`：缺失即拒，不给默认值——
 * 时间范围的"默认值"只能是**猜**，猜错就是查到别人以为的那段时间。
 */
export function requireIsoTimestamp(raw: unknown, field: string): string {
  const value = parseIsoTimestamp(raw, field);
  if (value === undefined) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 必填`, {
      field,
      reason: "该参数必填，取值必须是 ISO 8601 时间戳（如 2026-12-20T08:00:00.000Z）",
    });
  }
  return value;
}

/**
 * 解析布尔型查询参数。
 *
 * 只接受 `"true"` / `"false"` 两个字面量——OpenAPI 里 `type: boolean` 的
 * 查询串表示就是这样。`"1"` / `"yes"` 这种"看起来也像布尔"的值一律拒，
 * 免得同一个参数在不同调用方眼里有两种含义。
 */
export function parseBooleanValue(raw: unknown, field: string): boolean | undefined {
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 取值非法`, {
    field,
    reason: "取值必须是 true 或 false",
  });
}

/**
 * 解析 ISO 8601 时间戳型的查询参数。
 *
 * 时间范围参数（`range_start` / `range_end`）在 OpenAPI 里是
 * `type: string, format: date-time`——但 JSON Schema 的 `format` 在
 * OpenAPI 3.1 里默认**只是注解**，不会替服务端校验。
 *
 * 所以这里显式解析：非法时间戳在**用例之前**就被拒（`10001`），
 * 而不是沉到 SQL 里让 PostgreSQL 报一个调用方看不懂的错。
 *
 * 归一化成 `toISOString()` 再往下传：入参的 `+08:00` 与 `Z` 两种写法
 * 会被归一成同一个时刻，避免"看起来不同、其实相同"的时间边界。
 */
export function parseIsoTimestamp(raw: unknown, field: string): string | undefined {
  const value = optionalStringValue(raw, field);
  if (value === undefined) {
    return undefined;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${field} 不是合法时间戳`, {
      field,
      reason: "取值必须是 ISO 8601 时间戳（如 2026-12-19T08:00:00.000Z）",
    });
  }
  return new Date(parsed).toISOString();
}

/**
 * 拒绝未知的键（查询参数或请求体字段）。
 *
 * `scope` 只影响错误文案：`"未知查询参数"` / `"未知请求体字段"`。
 * `details.field` 永远指向**第一个**未知键——多个未知键时一次只报一个，
 * 免得错误详情本身变成一堆噪音。
 */
export function rejectUnknownKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  scope: string,
): void {
  const unknownKeys = Object.keys(record).filter((key) => !allowed.includes(key));
  const unknownKey = unknownKeys[0];
  if (unknownKey !== undefined) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, `${scope}：${unknownKey}`, {
      field: unknownKey,
      reason: `未知键：${unknownKeys.join("、")}`,
    });
  }
}

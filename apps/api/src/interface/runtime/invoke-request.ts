/**
 * `InvokeRequest` 请求体的解析与校验。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `InvokeRequest` schema、
 * `docs/contracts/api-index.md` §8（`Idempotency-Key` 走请求头，C-70）、
 * `docs/contracts/stream-async.md` §1（流式只能走 `/invoke/stream`，C-110）。
 *
 * ## 为什么这里**真的**拒绝未知字段
 *
 * OpenAPI 里 `InvokeRequest` 写的是 `additionalProperties: false`。
 * 如果服务端默默接受未知字段，契约说的和代码做的就不是一回事：调用方
 * 把 `option.async`（少个 s）传进来，服务端当作没传，任务同步跑完了，
 * 调用方却按异步在轮询——这种错误要等到线上超时才暴露。
 *
 * ## 端点差异在**解析层**表达
 *
 * `stream` 与 `async` 互斥、同步端点不接受 `stream=true`、流式端点不接受
 * `stream=false`、调试端点不接受 `async=true`——这些是**端点级**规则，
 * 所以由解析器按 `mode` 判定，而不是让用例层去猜"当前是哪个端点"。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

/** 端点模式：同步端点 / 流式端点 / 调试端点。 */
export type InvokeEndpointMode = "sync" | "stream" | "debug";

/** 顶层允许的字段（openapi `InvokeRequest`）。 */
const TOP_LEVEL_KEYS = new Set(["capability", "input", "options"]);

/** `options` 里允许的字段。 */
const OPTION_KEYS = new Set(["stream", "async", "timeout_ms", "idempotency_key"]);

/** `options.idempotency_key` 的长度上限（api-index §8.1）。 */
const IDEMPOTENCY_KEY_MAX_LENGTH = 128;

/** 解析后的请求体。 */
export interface InvokeRequestBody {
  readonly capability: string;
  readonly input: Record<string, unknown>;
  readonly options?: {
    readonly stream?: boolean;
    readonly async?: boolean;
    readonly timeout_ms?: number;
    readonly idempotency_key?: string;
  };
}

/**
 * 解析并校验请求体。
 *
 * @throws PlatformError `10001 INVALID_PARAM`（字段缺失、类型不合法、未知字段、
 *   端点模式冲突）。
 */
export function parseInvokeRequest(body: unknown, mode: InvokeEndpointMode): InvokeRequestBody {
  if (!isPlainObject(body)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体必须是 JSON 对象", {
      field: "body",
      reason: "请求体必须是 JSON 对象",
    });
  }

  const unknownKeys = Object.keys(body).filter((key) => !TOP_LEVEL_KEYS.has(key));
  const unknownKey = unknownKeys[0];
  if (unknownKey !== undefined) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "请求体含未知字段", {
      field: unknownKey,
      reason: `未知字段：${unknownKeys.join("、")}`,
    });
  }

  const capability = body["capability"];
  if (typeof capability !== "string" || capability.length === 0) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "capability 必须是字符串", {
      field: "capability",
      reason: "必填字段缺失或类型不合法",
    });
  }

  const input = body["input"];
  if (!isPlainObject(input)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "input 必须是 JSON 对象", {
      field: "input",
      reason: "必填字段缺失或类型不合法",
    });
  }

  const rawOptions = body["options"];
  // 缺省与 `{}` 在**语义**上不同（缺省 = 调用方没传任何可选项），但在做
  // 端点模式判定时等价——两者都意味着"没有 stream / async 指令"。
  const parsedOptions = parseOptions(rawOptions);
  const options = parsedOptions ?? {};

  // 端点模式冲突（C-110）。
  if ((mode === "sync" || mode === "debug") && options.stream === true) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "流式调用请使用 /invoke/stream 端点", {
      field: "options.stream",
      reason: mode === "debug" ? "调试端点不接受 stream=true" : "同步端点不接受 stream=true",
    });
  }
  // 调试是**同步探针**：不接受异步（C-141）。
  //
  // 为什么在这里拒而不是在用例层：CT-31 说入参校验在 Controller 层，
  // 非法入参必须**在用例被调用之前**就被拒——否则用例会先建任务再报错。
  if (mode === "debug" && options.async === true) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "调试调用不支持异步", {
      field: "options.async",
      reason: "调试调用是同步探针，请改用 /invoke 端点",
    });
  }
  if (mode === "stream") {
    if (options.stream === false) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "流式端点不接受 stream=false", {
        field: "options.stream",
        reason: "该端点只承载流式调用",
      });
    }
    if (options.async === true) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "流式与异步不能同时开启", {
        field: "options.async",
        reason: "异步调用请使用 /invoke 端点并设置 options.async=true",
      });
    }
  }
  if (options.stream === true && options.async === true) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "流式与异步不能同时开启", {
      field: "options",
      reason: "stream 与 async 互斥",
    });
  }

  const result: InvokeRequestBody = { capability, input };
  return parsedOptions === undefined ? result : { ...result, options: parsedOptions };
}

/** 解析 `options`；缺省返回 `undefined`（**不**返回空对象——空对象与缺省语义不同）。 */
function parseOptions(raw: unknown): InvokeRequestBody["options"] {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainObject(raw)) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "options 必须是 JSON 对象", {
      field: "options",
      reason: "类型不合法",
    });
  }

  const unknownKeys = Object.keys(raw).filter((key) => !OPTION_KEYS.has(key));
  const unknownKey = unknownKeys[0];
  if (unknownKey !== undefined) {
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "options 含未知字段", {
      field: `options.${unknownKey}`,
      reason: `未知字段：${unknownKeys.join("、")}`,
    });
  }

  const options: {
    stream?: boolean;
    async?: boolean;
    timeout_ms?: number;
    idempotency_key?: string;
  } = {};

  const stream = raw["stream"];
  if (stream !== undefined) {
    if (typeof stream !== "boolean") {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "options.stream 必须是布尔值", {
        field: "options.stream",
        reason: "类型不合法",
      });
    }
    options.stream = stream;
  }

  const async = raw["async"];
  if (async !== undefined) {
    if (typeof async !== "boolean") {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "options.async 必须是布尔值", {
        field: "options.async",
        reason: "类型不合法",
      });
    }
    options.async = async;
  }

  const timeout = raw["timeout_ms"];
  if (timeout !== undefined) {
    if (typeof timeout !== "number" || !Number.isInteger(timeout)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "options.timeout_ms 必须是整数", {
        field: "options.timeout_ms",
        reason: "类型不合法",
      });
    }
    options.timeout_ms = timeout;
  }

  const idempotencyKey = raw["idempotency_key"];
  if (idempotencyKey !== undefined) {
    if (typeof idempotencyKey !== "string") {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "options.idempotency_key 必须是字符串", {
        field: "options.idempotency_key",
        reason: "类型不合法",
      });
    }
    if (idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "options.idempotency_key 超长", {
        field: "options.idempotency_key",
        reason: `长度不得超过 ${IDEMPOTENCY_KEY_MAX_LENGTH} 字符`,
      });
    }
    options.idempotency_key = idempotencyKey;
  }

  return options;
}

/** 是否是"普通对象"（非 `null`、非数组）。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

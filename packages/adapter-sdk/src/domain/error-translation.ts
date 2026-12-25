/**
 * 上游错误 → 平台错误码的**翻译表**（契约 §6）。
 *
 * **契约依据**：[适配器契约 §6](../../../../docs/contracts/adapter-contract.md)：
 *   - §6.1 **方向约束**：只有**智能体 → 平台**方向允许 `200 + 非 0 code`；
 *     Adapter 的职责就是把「智能体侧的 200 + 非 0 code」或「上游私有错误」
 *     翻译成**平台侧的非 2xx + 平台码**；
 *   - §6.2 **映射表**：逐条给出上游信号 → 平台码 → HTTP；
 *   - §6.3 **翻译细则**：六条规则（本文件逐条实现）。
 *
 * ## 为什么这张表住在**领域层**
 *
 * 每一个 Profile 都要做翻译。抄一遍就会漂移——而且漂移**不会编译报错**：
 * 同一个上游 401，在 `legacy-rest` 里译成 `20003`、在 `openai-compat` 里译成
 * `50002`，外部看到的是两个完全不同的错误码，而排查时谁也想不到要去比这两处。
 *
 * ## 平台码优先于 HTTP 状态（§6.3 规则 3）
 *
 * 上游同时给出非 2xx HTTP 与结构化错误体时，**以结构化错误体为准**；
 * 若其 HTTP 与平台码不一致，**以平台码为准**（`code → HTTP` 是函数，
 * ADR-0008）。所以本文件的顺序是：结构化错误体 → 私有码映射 → HTTP 分段。
 */

import { ERROR_CODES, ERROR_CODE_META, isKnownErrorCode } from "@agentvisor/protocol";

/** 上游失败的原始信号。 */
export interface UpstreamFailure {
  /** 上游 HTTP 状态码。 */
  readonly status: number;
  /** 上游响应体（已解析）。不是 JSON 时为 `undefined`。 */
  readonly body?: unknown;
  /** 上游响应原文（用于 `details.raw_excerpt`）。 */
  readonly raw?: string;
  /** `adapter_config.error_map`：上游私有码 → 平台码。 */
  readonly error_map?: Readonly<Record<string, number>>;
  /** Profile 标识（写进 `details.adapter_type`）。 */
  readonly adapter_type: string;
  /** 生效超时（毫秒）；超时场景写进 `details.timeout_ms`。 */
  readonly timeout_ms?: number;
  /** 已耗时长（毫秒）。 */
  readonly elapsed_ms?: number;
}

/** 翻译结果。 */
export interface TranslatedFailure {
  /** 平台错误码。 */
  readonly code: number;
  /** 结构化上下文（写进包络的 `details`）。 */
  readonly details: Record<string, unknown>;
}

/** `raw_excerpt` 的最大长度（与 `packages/agent-runtime` 的同名常量一致）。 */
export const RAW_EXCERPT_LIMIT = 200;

/**
 * 上游 HTTP 状态 → 平台码。
 *
 * 契约 §6.2 **逐条列出的**行优先（401/403 → `20003`、429 → `10006`、超时 →
 * `30002`、上游不可用 → `50002`）；本表补齐**契约没有逐条列举**的状态，
 * 按分段归类，并在 `docs/contracts/adapter-contract.md` §12 登记为
 * 「实现层的分段补齐」，避免下游把补齐当成契约原文。
 */
const HTTP_STATUS_TRANSLATION: Readonly<Record<number, number>> = {
  400: ERROR_CODES.INVALID_PARAM,
  401: ERROR_CODES.CREDENTIAL_INVALID,
  403: ERROR_CODES.CREDENTIAL_INVALID,
  404: ERROR_CODES.NOT_FOUND,
  405: ERROR_CODES.INVALID_PARAM,
  408: ERROR_CODES.AGENT_TIMEOUT,
  409: ERROR_CODES.CONFLICT,
  413: ERROR_CODES.PAYLOAD_TOO_LARGE,
  415: ERROR_CODES.UNSUPPORTED_CONTENT_TYPE,
  422: ERROR_CODES.INVALID_PARAM,
  429: ERROR_CODES.RATE_LIMITED,
};

/** OpenAI 兼容形态的错误类型 → 平台码（契约 §5.2 明确给出）。 */
const OPENAI_ERROR_TYPE_TRANSLATION: Readonly<Record<string, number>> = {
  invalid_request_error: ERROR_CODES.INVALID_PARAM,
  authentication_error: ERROR_CODES.CREDENTIAL_INVALID,
  permission_error: ERROR_CODES.CREDENTIAL_INVALID,
  rate_limit_error: ERROR_CODES.RATE_LIMITED,
  not_found_error: ERROR_CODES.NOT_FOUND,
};

/** 是否是普通对象。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 截断上游原文。 */
function excerpt(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return raw.length <= RAW_EXCERPT_LIMIT ? raw : raw.slice(0, RAW_EXCERPT_LIMIT);
}

/**
 * 上游 body 里的 `code`。
 *
 * 用**判别联合**而不是 `{code, isPlatform}` 两个平铺字段：
 * `isPlatform: true` 时 `code` 必定是数字（平台码），
 * TypeScript 才能在调用点把 `code` 收窄成 `number`。
 */
type BodyCode =
  | { readonly code: number; readonly isPlatform: true }
  | { readonly code: number | string; readonly isPlatform: false };

/** 读取上游 body 里的 `code`（可能是数字，也可能是字符串形态的私有码）。 */
function readBodyCode(body: unknown): BodyCode | undefined {
  if (!isPlainObject(body)) {
    return undefined;
  }
  const raw = body["code"];
  if (typeof raw === "number" && Number.isInteger(raw)) {
    // `code: 0` 是**成功码**，不是错误码。失败路径上遇到它只能说明
    // "上游给的状态码与 body 自相矛盾"——按 HTTP 状态翻译，
    // 绝不能把成功码当成错误码透传出去（失败包络的 `code` 恒非 0，C-18）。
    if (raw === ERROR_CODES.OK) {
      return undefined;
    }
    return isKnownErrorCode(raw)
      ? { code: raw, isPlatform: true }
      : { code: raw, isPlatform: false };
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    const parsed = Number(raw);
    if (Number.isInteger(parsed)) {
      if (parsed === ERROR_CODES.OK) {
        return undefined;
      }
      return isKnownErrorCode(parsed)
        ? { code: parsed, isPlatform: true }
        : { code: parsed, isPlatform: false };
    }
    return { code: raw, isPlatform: false };
  }
  return undefined;
}

/** 读取 OpenAI 兼容形态的 `error.type`。 */
function readOpenAiErrorType(body: unknown): string | undefined {
  if (!isPlainObject(body)) {
    return undefined;
  }
  const error = body["error"];
  if (!isPlainObject(error)) {
    return undefined;
  }
  const type = error["type"];
  return typeof type === "string" ? type : undefined;
}

/**
 * 读取 OpenAI 兼容形态的 `error.code`（私有码候选）。
 *
 * OpenAI 把私有码放在 `error.code` 里而不是顶层 `code`，
 * 所以顶层读不到时要看这里（契约 §6.3 规则 2「私有码走映射表」）。
 * `null` 与非字符串非数字的值一律忽略——OpenAI 对多数错误返回 `code: null`。
 */
function readOpenAiErrorCode(body: unknown): number | string | undefined {
  if (!isPlainObject(body)) {
    return undefined;
  }
  const error = body["error"];
  if (!isPlainObject(error)) {
    return undefined;
  }
  const code = error["code"];
  if (typeof code === "number" && Number.isInteger(code)) {
    return code === ERROR_CODES.OK ? undefined : code;
  }
  if (typeof code === "string" && code.trim() !== "") {
    return code;
  }
  return undefined;
}

/** 私有码 → 平台码（走 `adapter_config.error_map`）。 */
function translatePrivateCode(
  privateCode: number | string,
  errorMap: Readonly<Record<string, number>> | undefined,
): number | undefined {
  if (errorMap === undefined) {
    return undefined;
  }
  const mapped = errorMap[String(privateCode)];
  if (typeof mapped !== "number" || !isKnownErrorCode(mapped)) {
    return undefined;
  }
  // 映射到成功码会让失败包络的 `code` 变成 0（C-18 不允许），视为未声明。
  return mapped === ERROR_CODES.OK ? undefined : mapped;
}

/**
 * 把上游失败翻译成平台错误码。
 *
 * 判定顺序（**顺序本身就是契约**）：
 *
 * 1. **结构化错误体里有平台码** → 原样透传（§6.3 规则 1）。
 * 2. **结构化错误体里有私有码** → 查 `error_map`；命中则翻译，
 *    未命中则落 `30004 ADAPTER_ERROR`（§6.3 规则 2）。
 * 3. **OpenAI 兼容形态的 `error.type`** → 按 §5.2 的映射表翻译。
 * 4. **OpenAI 兼容形态的 `error.code`** → 私有码路径（`error_map`，未声明则 `30004`）。
 * 5. **都没有** → 按 HTTP 状态分段（§6.2 + 本文件的补齐表）。
 */
export function translateUpstreamFailure(failure: UpstreamFailure): TranslatedFailure {
  const bodyCode = readBodyCode(failure.body);
  const openAiType = readOpenAiErrorType(failure.body);

  if (bodyCode !== undefined && bodyCode.isPlatform) {
    return {
      code: bodyCode.code,
      details: buildDetails(failure, { upstream_status: failure.status }),
    };
  }

  if (bodyCode !== undefined) {
    const privateKey = bodyCode.code;
    const mapped = translatePrivateCode(privateKey, failure.error_map);
    if (mapped !== undefined) {
      return {
        code: mapped,
        details: buildDetails(failure, {
          upstream_status: failure.status,
          upstream_code: privateKey,
        }),
      };
    }
    return {
      code: ERROR_CODES.ADAPTER_ERROR,
      details: buildDetails(failure, {
        upstream_status: failure.status,
        upstream_code: privateKey,
        reason: "upstream private error code is not declared in adapter_config.error_map",
      }),
    };
  }

  if (openAiType !== undefined) {
    const mapped = OPENAI_ERROR_TYPE_TRANSLATION[openAiType];
    if (mapped !== undefined) {
      return {
        code: mapped,
        details: buildDetails(failure, {
          upstream_status: failure.status,
          upstream_error_type: openAiType,
        }),
      };
    }
  }

  const openAiCode = readOpenAiErrorCode(failure.body);
  if (openAiCode !== undefined) {
    const mapped = translatePrivateCode(openAiCode, failure.error_map);
    if (mapped !== undefined) {
      return {
        code: mapped,
        details: buildDetails(failure, {
          upstream_status: failure.status,
          upstream_code: openAiCode,
        }),
      };
    }
    return {
      code: ERROR_CODES.ADAPTER_ERROR,
      details: buildDetails(failure, {
        upstream_status: failure.status,
        upstream_code: openAiCode,
        reason: "upstream private error code is not declared in adapter_config.error_map",
      }),
    };
  }

  return {
    code: translateByHttpStatus(failure.status),
    details: buildDetails(failure, { upstream_status: failure.status }),
  };
}

/** 按 HTTP 状态分段翻译。 */
function translateByHttpStatus(status: number): number {
  const mapped = HTTP_STATUS_TRANSLATION[status];
  if (mapped !== undefined) {
    return mapped;
  }
  if (status >= 500) {
    return ERROR_CODES.DEPENDENCY_UNAVAILABLE;
  }
  if (status >= 400) {
    return ERROR_CODES.INVALID_PARAM;
  }
  return ERROR_CODES.ADAPTER_ERROR;
}

/** 组装 `details`。 */
function buildDetails(
  failure: UpstreamFailure,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  const details: Record<string, unknown> = {
    adapter_type: failure.adapter_type,
    ...extra,
  };
  if (failure.timeout_ms !== undefined) {
    details["timeout_ms"] = failure.timeout_ms;
  }
  if (failure.elapsed_ms !== undefined) {
    details["elapsed_ms"] = failure.elapsed_ms;
  }
  const raw = excerpt(failure.raw);
  if (raw !== undefined) {
    details["raw_excerpt"] = raw;
  }
  return details;
}

/**
 * 失败包络的 `message`：**取码表的 `name_en`**（§6.3 规则 5）。
 *
 * 不透传上游的中文或长文本——那放进 `details.raw_excerpt`。
 */
export function failureMessage(code: number): string {
  return ERROR_CODE_META[code]?.nameEn ?? "adapter error";
}

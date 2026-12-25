/**
 * 智能体响应归一化（领域内核）。
 *
 * **契约依据**：
 *   - `docs/contracts/response-envelope.md` §2 / §3：包络字段集恒为 6 项，
 *     失败时 `data` 恒为 `null`；
 *   - `docs/conflict-ledger.md` C-53 / C-12：**只有智能体 → 平台方向**允许
 *     `HTTP 200 + 非 0 code`；平台 → 智能体方向没有这条豁免；
 *   - `docs/contracts/error-codes.yaml` `30005 AGENT_BAD_RESPONSE`、
 *     `30013 OUTPUT_SCHEMA_VIOLATION`；
 *   - `docs/roadmap/milestones.md` M2-4 / M2-5 / M2-6。
 *
 * ## 与 `packages/adapter-sdk` 的分工
 *
 * ## 它管的是哪一段
 *
 * 本模块处理的是**平台侧收到的响应原文**：上游是**一段原始文本**，需要先判断
 * 它是不是合法 JSON、是不是合法的 6 字段包络、业务码是否在平台真源内，
 * 然后才谈归一化。
 *
 * 两种契约模式**共用**这一段：`native` 的响应体直接来自智能体；`adapted` 的
 * 响应体来自适配器宿主（内部 RPC 的响应体，见
 * `docs/contracts/adapter-runtime.md` §4）——宿主造出来的包络也是 6 字段平台包络，
 * 所以归一化口径天然一致（C-53 / C-12）。
 *
 * `adapter-sdk` 那一侧负责的是**宿主与上游之间**的那一段
 * （`translateUpstreamFailure` / `adapterSuccessEnvelope` /
 * `adapterFailureEnvelope`）：把上游的原始响应翻译成平台包络。宿主造出来的
 * 包络到了平台侧**还要再过一遍**本模块的校验——两层都查，因为中间隔了
 * 一个进程，那是一条不能省的信任边界。
 *
 * 本文件是**纯 TypeScript**：不引 NestJS、不引数据库驱动（ES-10）。
 *
 * ## 它的家
 *
 * 本文件住在 `@agentvisor/agent-runtime`——响应归一化同时服务 api 直调与
 * 编排 agent 节点（ES-04 / ES-14）。**必须只有一份**：C-53（只有智能体 → 平台
 * 方向允许 `200 + 非 0 code`）这条规则抄两遍，迟早会出现"直调按一种口径、
 * 编排按另一种口径"，而这种漂移**不会编译报错**。
 */

import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020";
import { ERROR_CODES, PlatformError, isKnownErrorCode } from "@agentvisor/protocol";

/** 统一包络的 6 个字段（C-18）。 */
export interface AgentEnvelopeShape {
  readonly code: number;
  readonly message: string;
  readonly data: unknown;
  readonly trace_id: string;
  readonly request_id: string;
  readonly timestamp: string;
}

/** 归一化结果的三种形态。 */
export type AgentOutcome =
  | { readonly kind: "success"; readonly envelope: AgentEnvelopeShape }
  | { readonly kind: "biz_error"; readonly code: number; readonly message: string }
  | { readonly kind: "malformed"; readonly reason: string; readonly raw_excerpt: string };

/** `raw_excerpt` 的最大长度：错误详情不是垃圾桶，不该把整段上游响应塞进去。 */
const RAW_EXCERPT_LIMIT = 200;

/** 包络必填字段（顺序即契约里的顺序，便于拼错误信息）。 */
const REQUIRED_ENVELOPE_FIELDS = [
  "code",
  "message",
  "data",
  "trace_id",
  "request_id",
  "timestamp",
] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 截断原始响应片段。 */
function excerpt(raw: string): string {
  return raw.length <= RAW_EXCERPT_LIMIT ? raw : raw.slice(0, RAW_EXCERPT_LIMIT);
}

/**
 * 解析并校验智能体侧返回的原始响应体。
 *
 * @param raw 上游响应体原文（**未解析**）。
 */
export function parseAgentEnvelope(raw: string): AgentOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      kind: "malformed",
      reason: "response body is not valid JSON",
      raw_excerpt: excerpt(raw),
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      kind: "malformed",
      reason: "response body is not a JSON object",
      raw_excerpt: excerpt(raw),
    };
  }

  for (const field of REQUIRED_ENVELOPE_FIELDS) {
    if (!(field in parsed)) {
      return {
        kind: "malformed",
        reason: `envelope missing required field: ${field}`,
        raw_excerpt: excerpt(raw),
      };
    }
  }

  const code = parsed["code"];
  if (typeof code !== "number" || !Number.isInteger(code)) {
    return {
      kind: "malformed",
      reason: "envelope code is not an integer",
      raw_excerpt: excerpt(raw),
    };
  }

  const message = parsed["message"];
  if (typeof message !== "string") {
    return {
      kind: "malformed",
      reason: "envelope message is not a string",
      raw_excerpt: excerpt(raw),
    };
  }

  if (code !== ERROR_CODES.OK && !isKnownErrorCode(code)) {
    // 智能体用了一个平台真源里没有登记的码——它无法映射到任何 HTTP 状态，
    // 放行会让平台对外吐出一个没有语义的码位。这类响应按"非法响应"处理。
    return {
      kind: "malformed",
      reason: `envelope code ${code} is not a known platform error code`,
      raw_excerpt: excerpt(raw),
    };
  }

  if (code !== ERROR_CODES.OK) {
    // C-53：智能体侧允许 200 + 非 0 code，这里把它识别成业务错误，
    // 由调用方翻成平台侧的非 2xx 包络。
    return { kind: "biz_error", code, message };
  }

  return {
    kind: "success",
    envelope: {
      code,
      message,
      data: parsed["data"] ?? null,
      trace_id: String(parsed["trace_id"]),
      request_id: String(parsed["request_id"]),
      timestamp: String(parsed["timestamp"]),
    },
  };
}

/** 输出 schema 校验结果。 */
export type OutputValidationResult =
  { readonly ok: true } | { readonly ok: false; readonly path: string; readonly reason: string };

/** 已编译的校验器缓存（按 schema 的 JSON 文本做键）。 */
const compiledSchemas = new Map<string, ValidateFunction>();

function compileSchema(schema: Record<string, unknown>): ValidateFunction {
  const key = JSON.stringify(schema);
  const cached = compiledSchemas.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const ajv = new Ajv2020({
    // 能力声明的 schema 来自接入方，可能带 Ajv 不认识的扩展关键字；
    // `strict: false` 让它们被忽略而不是报错。
    strict: false,
    allErrors: true,
    validateFormats: true,
  });
  const validator = ajv.compile(schema);
  compiledSchemas.set(key, validator);
  return validator;
}

/**
 * 把 Ajv 的报错翻译成「JSON Pointer 路径 + 原因」。
 *
 * `required` 是特例：Ajv 把它的 `instancePath` 指向**父对象**，
 * 真正的缺失字段在 `params.missingProperty` 里——不翻译的话，
 * "缺了 items" 会被报成"根对象有问题"，排障时看不出是哪一项。
 */
function describeError(error: ErrorObject): { path: string; reason: string } {
  if (error.keyword === "required") {
    const missing = (error.params as { missingProperty?: string } | undefined)?.missingProperty;
    const base = error.instancePath === "" ? "" : error.instancePath;
    const path = missing === undefined ? base : `${base}/${missing}`;
    return { path, reason: error.message ?? "missing required property" };
  }
  return {
    path: error.instancePath === "" ? "/" : error.instancePath,
    reason: error.message ?? "schema violation",
  };
}

/**
 * 校验智能体返回的 `data` 是否符合能力声明的 `output_schema`。
 *
 * M2-5：`data` 不符合 `output_schema` → `30013 OUTPUT_SCHEMA_VIOLATION`，误判率 0。
 */
export function validateAgentOutput(
  data: unknown,
  outputSchema: Record<string, unknown>,
): OutputValidationResult {
  const validator = compileSchema(outputSchema);
  if (validator(data)) {
    return { ok: true };
  }
  const first = (validator.errors ?? [])[0];
  if (first === undefined) {
    return { ok: false, path: "/", reason: "schema violation" };
  }
  const described = describeError(first);
  return { ok: false, path: described.path, reason: described.reason };
}

/**
 * 校验输出并在违规时抛 `30013 OUTPUT_SCHEMA_VIOLATION`。
 *
 * @param capability 能力名（写进 `details.capability`）。
 */
export function assertAgentOutput(
  data: unknown,
  outputSchema: Record<string, unknown>,
  capability: string,
): void {
  const result = validateAgentOutput(data, outputSchema);
  if (result.ok) {
    return;
  }
  throw new PlatformError(
    ERROR_CODES.OUTPUT_SCHEMA_VIOLATION,
    "智能体输出不符合能力声明的 Schema",
    {
      capability,
      path: result.path,
      reason: result.reason,
    },
  );
}

/**
 * 参考 Profile ①：**HTTP REST 存量接口**。
 *
 * **契约依据**：[适配器契约 §5.1](../../../../docs/contracts/adapter-contract.md)：
 *
 * | 项           | 契约要求                                                        |
 * | ------------ | --------------------------------------------------------------- |
 * | 入站 → 出站  | `POST {base_url}{invoke_path}`，请求体由 `adapter_config` 模板拼装 |
 * | 能力映射     | `capability` → `adapter_config.routes[].path`；`input` → `adapter_config.routes[].field_map` |
 * | 错误翻译要点 | 上游 4xx/5xx → 平台码；上游 `200` + 私有业务码 → 平台码；上游非 JSON → `30005` |
 * | 流式 / 异步  | 流式：上游为 chunked JSON 时用 NDJSON 逐行转 `delta`；异步：上游有"提交 + 查询"两段式接口时支持 |
 * | 注意事项     | 上游字段名与能力 schema 不一致时**只做映射不做语义改写**；映射失败 → `30004` |
 *
 * ## 为什么配置来自 `ctx.adapter_config` 而不是构造函数
 *
 * 契约 §5.1 的映射规则写的是 **`adapter_config.routes[]`**，
 * §6.3 规则 2 写的是 **`adapter_config.error_map`**，
 * §3.3 又说「`adapter_config` 不符合 Profile 的 `config_schema` → 注册期拦截」。
 *
 * 三处合起来说明一件事：**`adapter_config` 是"这条部署怎么接"的描述，
 * `config_schema` 是"这类 Profile 的 `adapter_config` 长什么样"的描述。**
 *
 * 所以配置**不能**烤进适配器实例——同一套 `legacy-rest` 代码要服务多条部署，
 * 每条部署的路由表、字段映射、错误映射都不同。适配器实例只持有**代码**，
 * 每次调用从 `ctx.adapter_config` 读**这一条部署的**配置。
 *
 * ## 为什么"映射失败"是 `30004` 而不是 `10001`
 *
 * `10001 INVALID_PARAM` 是**调用方**的入参问题——平台已经校验过 `input_schema`，
 * 才轮到 Adapter。但 `field_map` 声明的字段在 `input` 里不存在，说明**映射表与
 * 能力 schema 对不上**——这是平台侧的部署配置问题，不是调用方的错。
 * `30004 ADAPTER_ERROR` 的语义正是「Adapter 在协议转换过程中失败」。
 *
 * ## 为什么"只做映射不做语义改写"
 *
 * 契约明写：上游字段名与能力 schema 不一致时**只做映射**。
 * 也就是说 `input.amount` → 上游 `money` 时只换名字，**不做单位换算**、
 * **不做类型强转**、**不做默认值填充**。任何"聪明"的改写都会让适配行为
 * 依赖具体上游，Profile 就退化成了不可移植的一次性代码。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { BaseAdapter } from "../application/base-adapter";
import {
  adapterFailureEnvelope,
  adapterSuccessEnvelope,
  injectCredential,
  translateUpstreamFailure,
  type AdapterContext,
  type AdapterHealthReport,
  type AdapterRequest,
  type AdapterResponse,
  type AdapterStreamEvent,
} from "../domain";

import { readLines } from "./line-reader";
import { joinUrl, type OutboundHttpClient } from "./outbound-http.client";

/** 一条能力 → 上游路由的映射。 */
export interface LegacyRestRoute {
  /** 平台能力名。 */
  readonly capability: string;
  /** 上游路径（相对 `base_url`）。 */
  readonly path: string;
  /** 上游方法，缺省 `POST`。 */
  readonly method?: string;
  /**
   * 字段映射：**平台输入字段名 → 上游字段名**。
   *
   * 缺省表示**原样透传**整个 `input`。一旦声明，则**只有**映射表里的字段
   * 会被送出——这是刻意的：显式白名单比"忘了排除某个字段"更安全。
   */
  readonly field_map?: Readonly<Record<string, string>>;
  /** 追加的固定请求头。 */
  readonly headers?: Readonly<Record<string, string>>;
}

/** `legacy-rest` 的私有配置（对应 `adapter_config`）。 */
export interface LegacyRestAdapterConfig {
  /** 能力 → 路由 的映射表。 */
  readonly routes: readonly LegacyRestRoute[];
  /** 上游私有码 → 平台码（契约 §6.3 规则 2）。 */
  readonly error_map?: Readonly<Record<string, number>>;
  /** NDJSON 流式里取增量文本的字段名，缺省 `content`。 */
  readonly delta_field?: string;
}

/**
 * `legacy-rest` 参考适配器。
 *
 * 适配器实例只持有**代码**；配置每次从 `ctx.adapter_config` 读。
 */
export class LegacyRestAdapter extends BaseAdapter {
  constructor(
    private readonly profileId: string,
    private readonly http: OutboundHttpClient,
  ) {
    super();
  }

  override async invoke(req: AdapterRequest, ctx: AdapterContext): Promise<AdapterResponse> {
    const config = readLegacyRestConfig(ctx);
    const route = config.routes.find((item) => item.capability === req.capability);
    if (route === undefined) {
      return this.failure(ctx, ERROR_CODES.ADAPTER_ERROR, {
        reason: `no route configured for capability ${req.capability}`,
      });
    }

    let payload: Record<string, unknown>;
    try {
      payload = buildPayload(req, route);
    } catch (error) {
      return this.failure(ctx, ERROR_CODES.ADAPTER_ERROR, {
        reason: error instanceof Error ? error.message : String(error),
      });
    }

    const response = await this.http.request({
      url: joinUrl(ctx.runtime.base_url, route.path),
      method: route.method ?? "POST",
      headers: buildHeaders(req, ctx, route),
      body: JSON.stringify(payload),
      signal: ctx.signal,
      timeout_ms: ctx.timeout_ms,
    });

    return this.buildInvokeOutcome(
      response.status,
      response.body,
      response.elapsed_ms,
      ctx,
      config,
    );
  }

  override invokeStream(
    req: AdapterRequest,
    ctx: AdapterContext,
  ): AsyncIterable<AdapterStreamEvent> {
    return this.streamNdjson(req, ctx);
  }

  override async healthProbe(ctx: AdapterContext): Promise<AdapterHealthReport> {
    const startedAt = Date.now();
    try {
      const response = await this.http.request({
        url: joinUrl(ctx.runtime.base_url, ctx.runtime.health_path),
        method: "GET",
        headers: { Accept: "application/json" },
        signal: ctx.signal,
        timeout_ms: ctx.timeout_ms,
      });
      const healthy = response.status >= 200 && response.status < 300;
      return {
        healthy,
        upstream_status: response.status,
        reason: healthy ? undefined : `health probe returned HTTP ${response.status}`,
        elapsed_ms: Date.now() - startedAt,
      };
    } catch (error) {
      return {
        healthy: false,
        reason: error instanceof Error ? error.message : String(error),
        elapsed_ms: Date.now() - startedAt,
      };
    }
  }

  /** 把上游响应归一化成包络。 */
  private buildInvokeOutcome(
    status: number,
    raw: string,
    elapsedMs: number,
    ctx: AdapterContext,
    config: LegacyRestAdapterConfig,
  ): AdapterResponse {
    if (status < 200 || status >= 300) {
      const failure = translateUpstreamFailure({
        status,
        body: tryParseJson(raw),
        raw,
        error_map: config.error_map,
        adapter_type: this.profileId,
        timeout_ms: ctx.timeout_ms,
        elapsed_ms: elapsedMs,
      });
      return {
        envelope: adapterFailureEnvelope(failure.code, ctx, failure.details),
        elapsed_ms: elapsedMs,
      };
    }

    const parsed = tryParseJson(raw);
    if (parsed === undefined) {
      return this.failure(
        ctx,
        ERROR_CODES.AGENT_BAD_RESPONSE,
        { reason: "upstream response is not valid JSON" },
        elapsedMs,
      );
    }

    // 上游 `200` + 私有业务码：按 §6.3 的顺序翻译（平台码透传 → 私有码映射表）。
    const businessCode = readBusinessCode(parsed);
    if (businessCode !== undefined && !isSuccessCode(businessCode)) {
      const failure = translateUpstreamFailure({
        status,
        body: parsed,
        raw,
        error_map: config.error_map,
        adapter_type: this.profileId,
        timeout_ms: ctx.timeout_ms,
        elapsed_ms: elapsedMs,
      });
      return {
        envelope: adapterFailureEnvelope(failure.code, ctx, failure.details),
        elapsed_ms: elapsedMs,
      };
    }

    return {
      envelope: adapterSuccessEnvelope(extractData(parsed), ctx),
      elapsed_ms: elapsedMs,
    };
  }

  /** NDJSON 逐行转 `delta`。 */
  private async *streamNdjson(
    req: AdapterRequest,
    ctx: AdapterContext,
  ): AsyncIterable<AdapterStreamEvent> {
    const config = readLegacyRestConfig(ctx);
    const route = config.routes.find((item) => item.capability === req.capability);
    if (route === undefined) {
      yield this.streamError(
        ctx,
        ERROR_CODES.ADAPTER_ERROR,
        `no route configured for capability ${req.capability}`,
      );
      return;
    }

    let payload: Record<string, unknown>;
    try {
      payload = buildPayload(req, route);
    } catch (error) {
      yield this.streamError(
        ctx,
        ERROR_CODES.ADAPTER_ERROR,
        error instanceof Error ? error.message : String(error),
      );
      return;
    }

    const response = await this.http.openStream({
      url: joinUrl(ctx.runtime.base_url, route.path),
      method: route.method ?? "POST",
      headers: {
        ...buildHeaders(req, ctx, route),
        Accept: "application/x-ndjson",
      },
      body: JSON.stringify(payload),
      signal: ctx.signal,
      timeout_ms: ctx.timeout_ms,
    });

    if (response.status < 200 || response.status >= 300) {
      const failure = translateUpstreamFailure({
        status: response.status,
        body: tryParseJson(response.body),
        raw: response.body,
        error_map: config.error_map,
        adapter_type: this.profileId,
        timeout_ms: ctx.timeout_ms,
        elapsed_ms: response.elapsed_ms,
      });
      yield this.streamError(ctx, failure.code, failure.details["reason"] as string | undefined);
      return;
    }

    if (response.stream === undefined) {
      yield this.streamError(
        ctx,
        ERROR_CODES.ADAPTER_ERROR,
        "upstream returned no response stream",
      );
      return;
    }

    const deltaField = config.delta_field ?? "content";
    for await (const line of readLines(response.stream)) {
      if (line.trim() === "") {
        continue;
      }
      const parsed = tryParseJson(line);
      if (parsed === undefined) {
        yield this.streamError(
          ctx,
          ERROR_CODES.AGENT_BAD_RESPONSE,
          "upstream stream line is not valid JSON",
        );
        return;
      }
      const content = readDelta(parsed, deltaField);
      if (content === undefined) {
        continue;
      }
      yield {
        event: "delta",
        data: { trace_id: ctx.trace_id, span_id: "", content },
      };
    }

    yield {
      event: "end",
      data: { trace_id: ctx.trace_id, span_id: "" },
    };
  }

  /** 构造失败包络。 */
  private failure(
    ctx: AdapterContext,
    code: number,
    extra: Record<string, unknown>,
    elapsedMs?: number,
  ): AdapterResponse {
    const envelope = adapterFailureEnvelope(code, ctx, { adapter_type: this.profileId, ...extra });
    return elapsedMs === undefined ? { envelope } : { envelope, elapsed_ms: elapsedMs };
  }

  /** 构造流内错误事件。 */
  private streamError(ctx: AdapterContext, code: number, reason?: string): AdapterStreamEvent {
    return {
      event: "error",
      data: { trace_id: ctx.trace_id, span_id: "", code, message: reason },
    };
  }
}

/**
 * 从 `ctx.adapter_config` 读出 `legacy-rest` 的配置。
 *
 * 读到的**不是**经过 JSON Schema 校验的值（校验在注册期由平台做），
 * 所以这里仍要做**类型收窄**——Profile 的 `config_schema` 是
 * "应该长这样"，而这里是"实际拿到了什么"，两者可能对不上（配置被手改过、
 * 或 Profile 版本升级后 `config_schema` 变宽了）。
 */
export function readLegacyRestConfig(ctx: AdapterContext): LegacyRestAdapterConfig {
  const raw = ctx.adapter_config ?? {};
  return {
    routes: readRoutes(raw["routes"]),
    error_map: readNumberMap(raw["error_map"]),
    delta_field: typeof raw["delta_field"] === "string" ? raw["delta_field"] : undefined,
  };
}

/** 读路由表。 */
function readRoutes(raw: unknown): LegacyRestRoute[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const routes: LegacyRestRoute[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    const capability = record["capability"];
    const path = record["path"];
    if (typeof capability !== "string" || typeof path !== "string") {
      continue;
    }
    routes.push({
      capability,
      path,
      method: typeof record["method"] === "string" ? record["method"] : undefined,
      field_map: readStringMap(record["field_map"]),
      headers: readStringMap(record["headers"]),
    });
  }
  return routes;
}

/** 读字符串字典。 */
function readStringMap(raw: unknown): Record<string, string> | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string") {
      result[key] = value;
    }
  }
  return result;
}

/** 读数值字典（错误码映射表）。 */
function readNumberMap(raw: unknown): Record<string, number> | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "number" && Number.isInteger(value)) {
      result[key] = value;
    }
  }
  return result;
}

/** 按 `field_map` 拼装请求体；映射缺失时抛错（由调用方转成 `30004`）。 */
function buildPayload(req: AdapterRequest, route: LegacyRestRoute): Record<string, unknown> {
  const fieldMap = route.field_map;
  if (fieldMap === undefined) {
    return { ...req.input };
  }
  const payload: Record<string, unknown> = {};
  for (const [inputKey, upstreamKey] of Object.entries(fieldMap)) {
    const value = req.input[inputKey];
    if (value === undefined) {
      throw new Error(`field_map 声明的输入字段缺失：${inputKey}`);
    }
    payload[upstreamKey] = value;
  }
  return payload;
}

/** 组装出站请求头（含凭证注入与链路透传）。 */
function buildHeaders(
  req: AdapterRequest,
  ctx: AdapterContext,
  route: LegacyRestRoute,
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    ...route.headers,
  };
  if (ctx.traceparent !== undefined) {
    headers["traceparent"] = ctx.traceparent;
  }
  if (req.options.idempotency_key !== undefined) {
    headers["Idempotency-Key"] = req.options.idempotency_key;
  }
  return injectCredential(headers, ctx.credential);
}

/** 解析 JSON；失败返回 `undefined`（不抛错——由调用方决定码位）。 */
function tryParseJson(raw: string): unknown {
  if (raw.trim() === "") {
    return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** 读取上游 body 里的业务码（数字或字符串形态的私有码）。 */
function readBusinessCode(body: unknown): number | string | undefined {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return undefined;
  }
  const code = (body as Record<string, unknown>)["code"];
  if (typeof code === "number" && Number.isInteger(code)) {
    return code;
  }
  if (typeof code === "string" && code.trim() !== "") {
    return code;
  }
  return undefined;
}

/** 业务码是否表示成功。 */
function isSuccessCode(code: number | string): boolean {
  if (typeof code === "number") {
    return code === ERROR_CODES.OK;
  }
  const parsed = Number(code);
  return Number.isInteger(parsed) && parsed === ERROR_CODES.OK;
}

/** 取上游的业务数据：带 `data` 字段时取之，否则取整个 body。 */
function extractData(body: unknown): unknown {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return body;
  }
  const record = body as Record<string, unknown>;
  return "data" in record ? record["data"] : record;
}

/** 从 NDJSON 行里取增量文本。 */
function readDelta(body: unknown, field: string): string | undefined {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return undefined;
  }
  const value = (body as Record<string, unknown>)[field];
  return typeof value === "string" ? value : undefined;
}

/**
 * 参考 Profile ②：**OpenAI 兼容接口**。
 *
 * **契约依据**：[适配器契约 §5.2](../../../../docs/contracts/adapter-contract.md)：
 *
 * | 项           | 契约要求                                                                        |
 * | ------------ | ------------------------------------------------------------------------------- |
 * | 入站 → 出站  | `POST /chat/completions`（或 `/responses`），body 为 `model` / `messages` / `stream` |
 * | 能力映射     | `input` → `messages[]`（`adapter_config.messages_map` 指定角色与内容字段）；`capability` → `model` 或固定值 |
 * | 错误翻译要点 | 上游 `{"error":{"message","type","code"}}` → 平台码；`type=invalid_request_error` → `10001`；`type=authentication_error` → `20003`；限流 → `10006` |
 * | 流式 / 异步  | 流式：上游 `data: {...}` 的 SSE → 平台 `delta`，Adapter 剥离 `[DONE]` 并补 `end`；异步：**不支持**（上游无任务模型） |
 * | 注意事项     | 上游 `finish_reason` → 平台 `end` 事件的 `finish_reason`；`usage` → 平台 `usage`；`seq` 由 Adapter 重新编号，不透传上游序号 |
 *
 * ## 为什么 `data` 是**定形对象**而不是纯文本
 *
 * 归一化后的 `data` 要被平台的 `output_schema` 校验（契约 §6.2 的 `30013`）。
 * 若 `data` 是"有 `usage` 时是对象、没 `usage` 时是字符串"，schema 就得写成
 * 联合类型——而联合类型的校验失败信息对使用者极不友好。
 * 所以这里固定为 `{ content, finish_reason, usage }` 三个键，
 * 缺值时为 `null`。形状恒定，schema 可写。
 *
 * ## 为什么 `seq` 由平台侧分配而 Adapter 不给
 *
 * 契约 §5.2 明写「`seq` 由 Adapter 重新编号，**不透传**上游序号」。
 * OpenAI 兼容的 chunk 自带序号（且不保证从 1 开始），把它透传出去必然违反
 * 流式契约的 `seq` 规则。归一化层（`normalizeAdapterStream`）统一从 1 重新编号，
 * Adapter 只负责吐内容。
 *
 * ## 为什么配置来自 `ctx.adapter_config`
 *
 * 与 `legacy-rest` 同理：`adapter_config` 描述的是"这条部署怎么接"，
 * 同一套 `openai-compat` 代码要服务多条部署，模型名与消息字段映射逐部署不同。
 * 详见 `legacy-rest.adapter.ts` 顶部的说明。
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

import { parseSseData, readLines } from "./line-reader";
import { joinUrl, type OutboundHttpClient } from "./outbound-http.client";

/** `input` → `messages[]` 的映射规则。 */
export interface OpenAiMessagesMap {
  /** 输入里承载消息数组的字段名，缺省 `messages`。 */
  readonly input_field?: string;
  /** 消息体里角色字段名，缺省 `role`。 */
  readonly role_field?: string;
  /** 消息体里内容字段名，缺省 `content`。 */
  readonly content_field?: string;
  /** 输入里承载单条文本的字段名（`input` 不是消息数组时使用），缺省 `text`。 */
  readonly text_field?: string;
  /** 单条文本的默认角色，缺省 `user`。 */
  readonly default_role?: string;
}

/** `openai-compat` 的私有配置（对应 `adapter_config`）。 */
export interface OpenAiCompatAdapterConfig {
  /** 能力 → 模型名 的映射；优先于 `model`。 */
  readonly models?: Readonly<Record<string, string>>;
  /** 固定模型名（所有能力共用）。 */
  readonly model?: string;
  /** `input` → `messages[]` 的映射规则。 */
  readonly messages_map?: OpenAiMessagesMap;
  /** 上游路径，缺省 `/chat/completions`。 */
  readonly invoke_path?: string;
  /** 上游私有码 → 平台码（契约 §6.3 规则 2）。 */
  readonly error_map?: Readonly<Record<string, number>>;
}

/** 归一化后的业务数据（形状恒定）。 */
export interface OpenAiCompatResult {
  /** 助手消息正文；上游未给出时为 `null`。 */
  readonly content: string | null;
  /** 上游 `finish_reason`；上游未给出时为 `null`。 */
  readonly finish_reason: string | null;
  /** 上游 `usage`；上游未给出时为 `null`。 */
  readonly usage: Record<string, unknown> | null;
}

/**
 * `openai-compat` 参考适配器。
 *
 * 适配器实例只持有**代码**；配置每次从 `ctx.adapter_config` 读。
 */
export class OpenAiCompatAdapter extends BaseAdapter {
  constructor(
    private readonly profileId: string,
    private readonly http: OutboundHttpClient,
  ) {
    super();
  }

  override async invoke(req: AdapterRequest, ctx: AdapterContext): Promise<AdapterResponse> {
    const config = readOpenAiCompatConfig(ctx);
    let body: Record<string, unknown>;
    try {
      body = buildBody(req, config, false);
    } catch (error) {
      return this.failure(ctx, ERROR_CODES.ADAPTER_ERROR, {
        reason: error instanceof Error ? error.message : String(error),
      });
    }

    const response = await this.http.request({
      url: joinUrl(ctx.runtime.base_url, config.invoke_path ?? "/chat/completions"),
      method: "POST",
      headers: buildHeaders(req, ctx),
      body: JSON.stringify(body),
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
      return {
        envelope: adapterFailureEnvelope(failure.code, ctx, failure.details),
        elapsed_ms: response.elapsed_ms,
      };
    }

    const parsed = tryParseJson(response.body);
    if (parsed === undefined) {
      return this.failure(
        ctx,
        ERROR_CODES.AGENT_BAD_RESPONSE,
        { reason: "upstream response is not valid JSON" },
        response.elapsed_ms,
      );
    }

    return {
      envelope: adapterSuccessEnvelope(readResult(parsed), ctx),
      elapsed_ms: response.elapsed_ms,
    };
  }

  override invokeStream(
    req: AdapterRequest,
    ctx: AdapterContext,
  ): AsyncIterable<AdapterStreamEvent> {
    return this.streamSse(req, ctx);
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

  /** SSE 逐块转 `delta`。 */
  private async *streamSse(
    req: AdapterRequest,
    ctx: AdapterContext,
  ): AsyncIterable<AdapterStreamEvent> {
    const config = readOpenAiCompatConfig(ctx);
    let body: Record<string, unknown>;
    try {
      body = buildBody(req, config, true);
    } catch (error) {
      yield this.streamError(
        ctx,
        ERROR_CODES.ADAPTER_ERROR,
        error instanceof Error ? error.message : String(error),
      );
      return;
    }

    const response = await this.http.openStream({
      url: joinUrl(ctx.runtime.base_url, config.invoke_path ?? "/chat/completions"),
      method: "POST",
      headers: { ...buildHeaders(req, ctx), Accept: "text/event-stream" },
      body: JSON.stringify(body),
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

    let finishReason: string | undefined;
    let usage: Record<string, unknown> | undefined;

    for await (const line of readLines(response.stream)) {
      const payload = parseSseData(line);
      if (payload === undefined) {
        continue;
      }
      if (payload.trim() === "[DONE]") {
        break;
      }
      const chunk = tryParseJson(payload);
      if (chunk === undefined) {
        yield this.streamError(
          ctx,
          ERROR_CODES.AGENT_BAD_RESPONSE,
          "upstream stream chunk is not valid JSON",
        );
        return;
      }
      const error = readChunkError(chunk);
      if (error !== undefined) {
        const failure = translateUpstreamFailure({
          status: response.status,
          body: { error },
          raw: payload,
          error_map: config.error_map,
          adapter_type: this.profileId,
          timeout_ms: ctx.timeout_ms,
          elapsed_ms: response.elapsed_ms,
        });
        yield this.streamError(ctx, failure.code, failure.details["reason"] as string | undefined);
        return;
      }
      const chunkUsage = readUsage(chunk);
      if (chunkUsage !== undefined) {
        usage = chunkUsage;
      }
      const choice = readChoice(chunk);
      if (choice === undefined) {
        continue;
      }
      if (typeof choice["finish_reason"] === "string") {
        finishReason = choice["finish_reason"];
      }
      const content = readDeltaContent(choice);
      if (content === undefined) {
        continue;
      }
      yield {
        event: "delta",
        data: { trace_id: ctx.trace_id, span_id: "", content },
      };
    }

    const endData = {
      trace_id: ctx.trace_id,
      span_id: "",
      ...(finishReason === undefined ? {} : { finish_reason: finishReason }),
      ...(usage === undefined ? {} : { usage }),
    };
    yield { event: "end", data: endData };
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
 * 从 `ctx.adapter_config` 读出 `openai-compat` 的配置。
 *
 * 读到的**不是**经过 JSON Schema 校验的值（校验在注册期由平台做），
 * 所以这里仍要做**类型收窄**。
 */
export function readOpenAiCompatConfig(ctx: AdapterContext): OpenAiCompatAdapterConfig {
  const raw = ctx.adapter_config ?? {};
  return {
    models: readStringMap(raw["models"]),
    model: typeof raw["model"] === "string" ? raw["model"] : undefined,
    messages_map: readMessagesMap(raw["messages_map"]),
    invoke_path: typeof raw["invoke_path"] === "string" ? raw["invoke_path"] : undefined,
    error_map: readNumberMap(raw["error_map"]),
  };
}

/** 读 `messages_map`。 */
function readMessagesMap(raw: unknown): OpenAiMessagesMap | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const map: Record<string, string> = {};
  for (const key of ["input_field", "role_field", "content_field", "text_field", "default_role"]) {
    const value = record[key];
    if (typeof value === "string") {
      map[key] = value;
    }
  }
  return map;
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

/** 拼装出站请求体。 */
function buildBody(
  req: AdapterRequest,
  config: OpenAiCompatAdapterConfig,
  stream: boolean,
): Record<string, unknown> {
  const model = config.models?.[req.capability] ?? config.model;
  if (model === undefined || model === "") {
    throw new Error(
      `capability ${req.capability} 未配置模型名（adapter_config.models / adapter_config.model）`,
    );
  }
  return {
    model,
    messages: buildMessages(req.input, config.messages_map),
    stream,
  };
}

/** 组装出站请求头（含凭证注入与链路透传）。 */
function buildHeaders(req: AdapterRequest, ctx: AdapterContext): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (ctx.traceparent !== undefined) {
    headers["traceparent"] = ctx.traceparent;
  }
  if (req.options.idempotency_key !== undefined) {
    headers["Idempotency-Key"] = req.options.idempotency_key;
  }
  return injectCredential(headers, ctx.credential);
}

/**
 * 把平台 `input` 映射成 `messages[]`。
 *
 * 支持两种形态：
 *   - `input.messages` 是数组 → 逐条映射；
 *   - `input.text` 是字符串 → 单条消息（角色取 `default_role`）。
 *
 * 两种都不命中时**抛错**——由调用方转成 `30004`（契约 §5.2 的映射失败）。
 */
function buildMessages(
  input: Record<string, unknown>,
  map: OpenAiMessagesMap | undefined,
): Array<Record<string, unknown>> {
  const inputField = map?.input_field ?? "messages";
  const roleField = map?.role_field ?? "role";
  const contentField = map?.content_field ?? "content";
  const textField = map?.text_field ?? "text";
  const defaultRole = map?.default_role ?? "user";

  const raw = input[inputField];
  if (Array.isArray(raw)) {
    return raw.map((entry) => {
      if (typeof entry === "string") {
        return { [roleField]: defaultRole, [contentField]: entry };
      }
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error(`messages_map 声明的消息字段 ${inputField} 含非对象元素`);
      }
      const record = entry as Record<string, unknown>;
      const role = record[roleField];
      const content = record[contentField];
      if (typeof content !== "string") {
        throw new Error(`messages_map 声明的内容字段 ${contentField} 缺失或不是字符串`);
      }
      return {
        [roleField]: typeof role === "string" ? role : defaultRole,
        [contentField]: content,
      };
    });
  }

  const text = input[textField];
  if (typeof text === "string") {
    return [{ [roleField]: defaultRole, [contentField]: text }];
  }

  throw new Error(`input 缺少 ${inputField}（数组）或 ${textField}（字符串）`);
}

/** 读取上游响应里的业务结果。 */
function readResult(body: unknown): OpenAiCompatResult {
  const choice = readChoice(body);
  if (choice === undefined) {
    return { content: null, finish_reason: null, usage: readUsage(body) ?? null };
  }
  const finishReason = choice["finish_reason"];
  return {
    content: readMessageContent(choice) ?? null,
    finish_reason: typeof finishReason === "string" ? finishReason : null,
    usage: readUsage(body) ?? null,
  };
}

/** 读取首个 choice。 */
function readChoice(body: unknown): Record<string, unknown> | undefined {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return undefined;
  }
  const choices = (body as Record<string, unknown>)["choices"];
  if (!Array.isArray(choices) || choices.length === 0) {
    return undefined;
  }
  const first: unknown = choices[0];
  if (first === null || typeof first !== "object" || Array.isArray(first)) {
    return undefined;
  }
  return first as Record<string, unknown>;
}

/** 读取 `choices[0].message.content`。 */
function readMessageContent(choice: Record<string, unknown>): string | undefined {
  const message = choice["message"];
  if (message === null || typeof message !== "object" || Array.isArray(message)) {
    return undefined;
  }
  const content = (message as Record<string, unknown>)["content"];
  return typeof content === "string" ? content : undefined;
}

/** 读取 `choices[0].delta.content`。 */
function readDeltaContent(choice: Record<string, unknown>): string | undefined {
  const delta = choice["delta"];
  if (delta === null || typeof delta !== "object" || Array.isArray(delta)) {
    return undefined;
  }
  const content = (delta as Record<string, unknown>)["content"];
  return typeof content === "string" ? content : undefined;
}

/** 读取 `usage`。 */
function readUsage(body: unknown): Record<string, unknown> | undefined {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return undefined;
  }
  const usage = (body as Record<string, unknown>)["usage"];
  if (usage === null || typeof usage !== "object" || Array.isArray(usage)) {
    return undefined;
  }
  return usage as Record<string, unknown>;
}

/** 读取 chunk 里的 `error` 对象（流内错误）。 */
function readChunkError(body: unknown): Record<string, unknown> | undefined {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return undefined;
  }
  const error = (body as Record<string, unknown>)["error"];
  if (error === null || typeof error !== "object" || Array.isArray(error)) {
    return undefined;
  }
  return error as Record<string, unknown>;
}

/** 解析 JSON；失败返回 `undefined`。 */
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

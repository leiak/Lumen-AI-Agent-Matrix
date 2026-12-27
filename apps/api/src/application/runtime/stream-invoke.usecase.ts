/**
 * 流式调用用例（`POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream`）。
 *
 * 契约依据：
 *   - `docs/contracts/stream-async.md` §1（触发条件与判定失败场景）、
 *     §2（事件状态机 I-S1 ~ I-S4）、§3（事件字段与标识字段 C-09）、
 *     §4（`seq` 规则与 `30015`）、§5.1（客户端断开 → 取消上游 + 释放并发额度 +
 *     落 `call_kind=stream` 的调用记录）、§5.3（超时）；
 *   - `docs/security/rate-quota.md` §2 的 D1 / D2 / D3 / D6、规则 RQ-16
 *     （多维度命中取 D1 → D6 的第一个）、RQ-17（`40007` 的 `details` 字段集）、
 *     RQ-18（D2 的计数键用反查出的 `agent_id`）；
 *   - `docs/conflict-ledger.md` C-09 / C-12 / C-53 / C-107 / C-110。
 *
 * 本文件属于 `application` 层：**不含** SQL、不含 NestJS 装饰器、
 * 不含 HTTP 客户端（工程规范 ES-10 / ES-11 / ES-12）。
 *
 * ## 平台是**转发器**，不是**生成器**
 *
 * 平台**不自己造 `start` 事件**——它转发智能体发来的 `start`。若平台先发一个
 * 自己的 `start`，客户端就会看到两个 `start`，直接违反 I-S3（`start` 之后不得
 * 再次出现 `start`）。平台只做三件事：
 *
 *   ① **校验**：逐事件跑 `StreamProtocolValidator`，违规即以 `error` 事件收尾；
 *   ② **改写标识**：把 `trace_id` / `span_id` 换成**平台自己的**（C-09：W3C
 *      `traceparent` 为唯一权威，上游的标识只是镜像）；
 *   ③ **收尾兜底**：上游在 `end` / `error` 之前断开时，平台补一个 `30015` 的
 *      `error` 事件——客户端的流状态机要求以 `error` 或 `end` 收尾。
 *
 * ## 已经发出去的头改不回来
 *
 * SSE 的响应头在第一个事件之前就发出去了，所以流内的一切失败**都不能**再变成
 * HTTP 错误包络——只能以 `error` 事件（带 `code`）表达。这也是为什么**开流之前**
 * 的所有判定（限流、选路、`30007`、体积）都必须在 `execute` 里同步做完：
 * 那时还没发头，才能正常返回 4xx / 429。
 */

import { ERROR_CODES, PlatformError, newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  evaluatePayloadSize,
  evaluateQuota,
  evaluateRateLimitCounted,
  effectiveAgentQps,
} from "../../domain/runtime/limits";
import { measureResultBytes } from "@agentvisor/task-runtime/domain";
import {
  StreamProtocolValidator,
  type StreamEventType,
} from "../../domain/runtime/stream-protocol";
import { callAuditAction } from "@agentvisor/agent-runtime";
import type {
  AgentInvocationService,
  ResolvedInvocation,
  CallOutcome,
  CallRecordRepository,
  InvocationCounter,
  OutboundStreamEvent,
} from "@agentvisor/agent-runtime";

/** 能力名格式（OpenAPI `InvokeRequest.capability.pattern`）。 */
const CAPABILITY_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;

/** 平台转发给客户端的一条 SSE 消息。 */
export interface StreamMessage {
  readonly event: StreamEventType;
  readonly data: Record<string, unknown>;
}

/** 调用命令。 */
export interface StreamInvokeCommand {
  readonly agent_id: string;
  readonly capability: string;
  readonly input: Record<string, unknown>;
  readonly options?: {
    /** 流式端点上 `stream` 可显式给 `true`，也可省略。 */
    readonly stream?: boolean;
    /** 异步与流式互斥（C-110）：流式端点不接受 `async=true`。 */
    readonly async?: boolean;
    readonly timeout_ms?: number;
  };
}

/** 流式调用的结果。 */
export interface StreamInvocationOutcome {
  /** 本次流的调用记录 ID。 */
  readonly call_id: string;
  /** 平台转发给客户端的事件流。 */
  readonly messages: AsyncIterable<StreamMessage>;
  /**
   * 客户端断开时调用：向上游投递取消信号。
   *
   * 尽力而为——失败只告警不阻断（§6.2），返回值表示是否投递成功。
   */
  readonly cancel: () => Promise<boolean>;
}

/** 可调参数（默认值来自 `docs/security/rate-quota.md` §2）。 */
export interface StreamInvokeOptions {
  /** D1 项目级 QPS（默认 100）。 */
  readonly projectQps: number;
  /** D2 平台级智能体 QPS（默认 10）。 */
  readonly agentQps: number;
  /** D3 项目级并发 SSE 连接数（默认 50）。 */
  readonly maxStreamConnections: number;
  /** D6 请求体上限（默认 1MB）。 */
  readonly maxPayloadBytes: number;
  /** 速率窗口（秒）。 */
  readonly rateWindowSeconds: number;
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
}

/** D3 并发流连接数的水位作用域键（RQ-11）。 */
function streamScope(ctx: RequestContext): string {
  return `tenant:${ctx.tenant_id}:project:${ctx.project_id}:stream_connections`;
}

/** D2 智能体级计数的作用域键（RQ-18：用**反查出的** agent_id）。 */
function agentScope(ctx: RequestContext, agentId: string): string {
  return `tenant:${ctx.tenant_id}:agent:${agentId}:qps`;
}

export class StreamInvokeAgentUseCase {
  constructor(
    private readonly invocation: AgentInvocationService,
    private readonly counters: InvocationCounter,
    private readonly callRecords: CallRecordRepository,
    private readonly options: StreamInvokeOptions,
  ) {}

  /**
   * 打开一条流式调用。
   *
   * 判定顺序（**顺序本身就是契约**，RQ-16）：
   *   ① 参数校验（`10001`）；
   *   ② D1 项目级 QPS（`10006`）；
   *   ③ 选路（`20013` / `20014` / `30001` / `30014`）；
   *   ④ 能力不支持流式（`30007`）——**在 D2 之前**：这类请求压根不该消耗
   *      智能体级速率计数（RQ-21 的同理）；
   *   ⑤ D2 智能体级 QPS（`10006`）；
   *   ⑥ D3 项目级并发流连接数（`40007`）；
   *   ⑦ D6 请求体体积（`10007`）。
   *
   * @throws PlatformError `10001` / `10006` / `10007` / `20013` / `20014` /
   *   `30001` / `30007` / `30014` / `40007` / `50002` / `30002`。
   */
  async execute(
    command: StreamInvokeCommand,
    ctx: RequestContext,
  ): Promise<StreamInvocationOutcome> {
    const now = this.options.now?.() ?? new Date();

    // ① 参数校验 -------------------------------------------------------
    this.validateCommand(command);

    const body = {
      capability: command.capability,
      input: command.input,
      options: normalizeOptions(command.options),
    };
    const requestBytes = measureResultBytes(body);

    // ② D1 项目级 QPS ---------------------------------------------------
    await this.assertProjectRate(ctx, now);

    // ③ 选路 -----------------------------------------------------------
    const resolved = await this.invocation.resolve(ctx, command.agent_id, command.capability, {
      timeout_ms: command.options?.timeout_ms,
    });

    // ④ 能力是否支持流式（`30007`）------------------------------------
    if (!resolved.capability.supports_stream) {
      throw new PlatformError(ERROR_CODES.STREAM_UNSUPPORTED, "能力不支持流式", {
        capability: command.capability,
        agent_id: resolved.route.agent_id,
      });
    }

    // ⑤ D2 智能体级 QPS -------------------------------------------------
    await this.assertAgentRate(ctx, resolved.route.agent_id, resolved.route.rate_limit_qps, now);

    // ⑥ D3 项目级并发流连接数（`40007`）---------------------------------
    const scope = streamScope(ctx);
    const gauge = await this.counters.incrementGauge(scope);
    const quota = evaluateQuota({
      scope,
      limit: this.options.maxStreamConnections,
      used: Math.max(0, gauge - 1),
      window: "in_flight",
      reset_at: now,
      now,
    });
    if (!quota.allowed) {
      // 占用了额度又判定超限 → 立刻还回去，不能让水位虚高。
      await this.counters.decrementGauge(scope);
      throw quota.error ?? new PlatformError(ERROR_CODES.QUOTA_EXCEEDED, "配额超限", { scope });
    }

    // ⑦ D6 请求体体积（`10007`）----------------------------------------
    const size = evaluatePayloadSize(requestBytes, this.options.maxPayloadBytes);
    if (!size.allowed) {
      await this.counters.decrementGauge(scope);
      throw size.error ?? new PlatformError(ERROR_CODES.PAYLOAD_TOO_LARGE, "请求体过大", {});
    }

    // 开流 ---------------------------------------------------------------
    const callId = newId("call");
    let upstream: AsyncIterable<OutboundStreamEvent>;
    try {
      upstream = await this.invocation.openStream(ctx, resolved, {
        capability: command.capability,
        input: command.input,
        timeout_ms: command.options?.timeout_ms,
        call_kind: "stream",
        // 取消关联键 = 本次流的 call_id：客户端断开时按它中止在途请求（§5.1）。
        cancel_key: callId,
      });
    } catch (error) {
      // 开流失败 → 额度归还，否则这条连接会一直占着 D3 的水位。
      await this.counters.decrementGauge(scope);
      throw error;
    }

    const spanId = newId("span");
    return {
      call_id: callId,
      messages: this.relay({
        ctx,
        upstream,
        resolved,
        scope,
        callId,
        spanId,
        capability: command.capability,
        startedAt: now,
      }),
      cancel: async () => this.invocation.cancelStream(ctx, resolved, callId),
    };
  }

  /**
   * 转发上游事件，并在流结束时收尾（释放 D3 水位 + 落调用记录）。
   *
   * 上游的事件序列由 `StreamProtocolValidator` 判定；平台转发的是**判定通过**
   * 的事件，判定不通过时以 `30015` 的 `error` 事件收尾并终止转发。
   */
  private async *relay(params: {
    readonly ctx: RequestContext;
    readonly upstream: AsyncIterable<OutboundStreamEvent>;
    readonly resolved: ResolvedInvocation;
    readonly scope: string;
    readonly callId: string;
    readonly spanId: string;
    readonly capability: string;
    readonly startedAt: Date;
  }): AsyncGenerator<StreamMessage> {
    const { ctx, upstream, resolved, scope, callId, spanId, capability, startedAt } = params;
    const validator = new StreamProtocolValidator(capability);

    let outcome: CallOutcome = "platform_error";
    let bizCode: number | undefined;
    let errorMessage: string | undefined;
    let outputBytes = 0;

    try {
      for await (const event of upstream) {
        const verdict = validator.accept({ event: event.event, data: event.data });
        if (!verdict.ok) {
          outcome = "platform_error";
          errorMessage = verdict.reason;
          yield protocolErrorMessage(ctx, spanId, verdict.reason);
          return;
        }

        const message = projectEvent(event, ctx.trace_id, spanId);
        if (message === null) {
          // 理论上不可达：必填字段已由领域校验器把关。这里是**兜底**，
          // 宁可判违规也不能把一个字段残缺的事件发给客户端。
          outcome = "platform_error";
          errorMessage = `stream event missing required fields: ${event.event}`;
          yield protocolErrorMessage(ctx, spanId, errorMessage);
          return;
        }

        if (message.event === "error") {
          outcome = "biz_error";
          bizCode = message.data["code"] as number;
        } else if (message.event === "end") {
          outcome = "success";
        }

        outputBytes += byteLength(message.data["content"]);
        yield message;
      }

      // 流自然结束：必须已以 `end` / `error` 收尾，否则是断流（I-S2）。
      const finished = validator.finish();
      if (!finished.ok) {
        outcome = "platform_error";
        errorMessage = finished.reason;
        yield protocolErrorMessage(ctx, spanId, finished.reason);
      }
    } finally {
      // §5.1 第 3 步：释放并发额度。
      await this.counters.decrementGauge(scope);

      // §5.1 第 4 步：落一条 `call_kind=stream` 的调用记录。
      await this.writeStreamRecord(ctx, {
        callId,
        resolved,
        capability,
        outcome,
        bizCode,
        errorMessage,
        outputBytes,
        startedAt,
        lastSeq: validator.lastDeltaSeq,
      });
    }
  }

  /** 落流式调用的调用记录。 */
  private async writeStreamRecord(
    ctx: RequestContext,
    input: {
      readonly callId: string;
      readonly resolved: ResolvedInvocation;
      readonly capability: string;
      readonly outcome: CallOutcome;
      readonly bizCode: number | undefined;
      readonly errorMessage: string | undefined;
      readonly outputBytes: number;
      readonly startedAt: Date;
      readonly lastSeq: number | null;
    },
  ): Promise<void> {
    const route = input.resolved.route;
    const meta: Record<string, unknown> = {
      instance_id: route.instance_id,
      contract_mode: route.contract_mode,
    };
    if (input.lastSeq !== null) {
      meta["last_seq"] = input.lastSeq;
    }

    const durationMs = Date.now() - input.startedAt.getTime();

    await this.callRecords.insert(
      ctx,
      {
        call_id: input.callId,
        tenant_id: ctx.tenant_id,
        project_id: ctx.project_id,
        environment_id: route.environment_id,
        deployment_id: route.deployment_id,
        agent_id: route.agent_id,
        version_id: route.version_id,
        capability: input.capability,
        caller_id: ctx.subject,
        call_kind: "stream",
        result: input.outcome,
        biz_code: input.bizCode,
        http_status: undefined,
        duration_ms: durationMs,
        hit_weight: route.weight,
        input_size: undefined,
        output_size: input.outputBytes,
        error_message: input.errorMessage,
        trace_id: ctx.trace_id,
        request_id: ctx.request_id,
        started_at: input.startedAt.toISOString(),
        finished_at: new Date().toISOString(),
        meta,
      },
      // A-01 / A-03：流式调用也是「调用」，同样 100% 写审计，
      // 且与调用记录**同事务**。动作是 `agent.invoke`（`call_kind='stream'`）。
      [
        {
          action: callAuditAction("stream"),
          resource_type: "call",
          resource_id: input.callId,
          detail: {
            call_kind: "stream",
            result: input.outcome,
            duration_ms: durationMs,
            ...(input.bizCode === undefined ? {} : { biz_code: input.bizCode }),
          },
        },
      ],
    );
  }

  /** 命令校验（`10001`）。 */
  private validateCommand(command: StreamInvokeCommand): void {
    if (!CAPABILITY_PATTERN.test(command.capability)) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "能力名不合法", {
        field: "capability",
        reason: "必须匹配 ^[a-z][a-z0-9_]{1,63}$",
      });
    }
    if (command.options?.stream === false) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "流式端点不接受 stream=false", {
        field: "options.stream",
        reason: "该端点只承载流式调用",
      });
    }
    if (command.options?.async === true) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "流式与异步不能同时开启", {
        field: "options.async",
        reason: "异步调用请使用 /invoke 端点并设置 options.async=true",
      });
    }
    if (command.options?.timeout_ms !== undefined) {
      const timeout = command.options.timeout_ms;
      if (!Number.isInteger(timeout) || timeout < 100 || timeout > 600_000) {
        throw new PlatformError(ERROR_CODES.INVALID_PARAM, "timeout_ms 不合法", {
          field: "options.timeout_ms",
          reason: "必须是 100 ~ 600000 之间的整数",
        });
      }
    }
  }

  /** D1 项目级 QPS。 */
  private async assertProjectRate(ctx: RequestContext, now: Date): Promise<void> {
    const scope = `tenant:${ctx.tenant_id}:project:${ctx.project_id}:qps`;
    const counted = await this.counters.countInWindow(scope, this.options.rateWindowSeconds, now);
    const decision = evaluateRateLimitCounted({
      scope,
      limit: this.options.projectQps,
      counted,
      now,
      window_seconds: this.options.rateWindowSeconds,
    });
    if (!decision.allowed && decision.error !== undefined) {
      throw decision.error;
    }
  }

  /** D2 智能体级 QPS（RQ-04：智能体自述速率只能收紧）。 */
  private async assertAgentRate(
    ctx: RequestContext,
    agentId: string,
    manifestQps: number,
    now: Date,
  ): Promise<void> {
    const scope = agentScope(ctx, agentId);
    const limit = effectiveAgentQps(this.options.agentQps, manifestQps);
    const counted = await this.counters.countInWindow(scope, this.options.rateWindowSeconds, now);
    const decision = evaluateRateLimitCounted({
      scope,
      limit,
      counted,
      now,
      window_seconds: this.options.rateWindowSeconds,
    });
    if (!decision.allowed && decision.error !== undefined) {
      throw decision.error;
    }
  }
}

/**
 * 把上游事件投影成平台事件。
 *
 * 字段集按 `docs/contracts/stream-async.md` §3 逐条裁剪：**只保留契约允许的
 * 字段**，上游多带的东西不转发（否则契约就只是"建议"而不是"约束"）。
 *
 * @returns `null` 表示事件字段残缺（调用方按协议违规处理）。
 */
function projectEvent(
  event: OutboundStreamEvent,
  traceId: string,
  spanId: string,
): StreamMessage | null {
  const data = event.data ?? {};
  const identity = { trace_id: traceId, span_id: spanId };

  switch (event.event) {
    case "start": {
      const out: Record<string, unknown> = { ...identity };
      if (typeof data["capability"] === "string") {
        out["capability"] = data["capability"];
      }
      if (data["usage"] !== undefined) {
        out["usage"] = data["usage"];
      }
      return { event: "start", data: out };
    }
    case "delta": {
      const content = data["content"];
      if (typeof content !== "string") {
        return null;
      }
      const out: Record<string, unknown> = { ...identity, seq: data["seq"], content };
      if (data["usage"] !== undefined) {
        out["usage"] = data["usage"];
      }
      return { event: "delta", data: out };
    }
    case "ping":
      return { event: "ping", data: { ...identity } };
    case "error": {
      const code = data["code"];
      const message = data["message"];
      if (typeof code !== "number" || typeof message !== "string") {
        return null;
      }
      return { event: "error", data: { ...identity, code, message } };
    }
    case "end": {
      const out: Record<string, unknown> = { ...identity };
      if (typeof data["finish_reason"] === "string") {
        out["finish_reason"] = data["finish_reason"];
      }
      if (data["usage"] !== undefined) {
        out["usage"] = data["usage"];
      }
      return { event: "end", data: out };
    }
    default:
      return null;
  }
}

/** 平台补发的协议违规 `error` 事件。 */
function protocolErrorMessage(ctx: RequestContext, spanId: string, reason: string): StreamMessage {
  return {
    event: "error",
    data: {
      trace_id: ctx.trace_id,
      span_id: spanId,
      code: ERROR_CODES.STREAM_PROTOCOL_VIOLATION,
      message: reason,
    },
  };
}

/** 字符串的 UTF-8 字节数（`call_records.output_size` 是**字节**）。 */
function byteLength(value: unknown): number {
  if (typeof value !== "string") {
    return 0;
  }
  return new TextEncoder().encode(value).length;
}

/** 归一化 `options`：丢掉未设置的字段。 */ function normalizeOptions(
  options: StreamInvokeCommand["options"],
): Record<string, unknown> {
  if (options === undefined) {
    return {};
  }
  const normalized: Record<string, unknown> = {};
  if (options.stream !== undefined) {
    normalized["stream"] = options.stream;
  }
  if (options.timeout_ms !== undefined) {
    normalized["timeout_ms"] = options.timeout_ms;
  }
  return normalized;
}

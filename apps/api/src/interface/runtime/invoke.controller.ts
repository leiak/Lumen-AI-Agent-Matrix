/**
 * 调用端点：同步 / 异步调用与流式调用。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `invokeAgent` / `invokeAgentStream`；
 *   - `docs/contracts/stream-async.md` §1（触发条件）、§3（事件字段）、§4（seq 规则）、
 *     §5.1（客户端断开 → 取消上游 + 释放并发额度）、§10.1（受理体字段集）；
 *   - `docs/contracts/api-index.md` §8（权限点）、AI-06 ~ AI-11（幂等）、§8.1（幂等键头）；
 *   - `docs/conflict-ledger.md` C-09（标识字段）、C-18（包络恒定 6 字段）、
 *     C-70（幂等键走请求头）、C-110（流式只走独立端点）。
 *
 * ## 端点契约速览
 *
 * | operationId        | 路径                                                | 权限点                |
 * | ------------------ | --------------------------------------------------- | --------------------- |
 * | `invokeAgent`      | `POST /v1/projects/{project_id}/agents/{agent_id}/invoke`       | `agent:invoke`        |
 * | `invokeAgentStream`| `POST /v1/projects/{project_id}/agents/{agent_id}/invoke/stream` | `agent:invoke_stream` |
 *
 * ## SSE 的两个"不能"
 *
 * ① **开流之前**的所有失败都必须走正常 HTTP 错误包络——那时响应头还没发出，
 *    还能返回 4xx / 429。所以限流、选路、`30007`（能力不支持流式）、体积检查
 *    都在用例里**同步**做完。
 * ② **开流之后**的失败不能再变成 HTTP 错误——头已经发出去了，只能以 `error`
 *    事件（带 `code`）收尾。客户端的流状态机要求以 `error` 或 `end` 收尾。
 *
 * ## 平台是转发器，不是生成器
 *
 * 平台**不自己造 `start` 事件**——它转发智能体发来的 `start`。
 * 若平台先发一个自己的 `start`，客户端就会看到两个 `start`，直接违反 I-S3。
 */

import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ERROR_CODES, newId, successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { InvokeAgentUseCase } from "../../application/runtime/invoke-agent.usecase";
import {
  StreamInvokeAgentUseCase,
  type StreamMessage,
} from "../../application/runtime/stream-invoke.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";
import { readIdempotencyKey } from "../http/request-headers";
import { parseInvokeRequest } from "./invoke-request";

/**
 * 只需设置响应头的最小响应面（不引入 express 类型依赖）。
 *
 * `@Res({ passthrough: true })`：**仍然**由 NestJS 负责写响应体与状态码，
 * 本层只借它写**额外的响应头**——同步调用的 `X-Platform-Route-Overhead-Ms`。
 */
interface HeaderResponseLike {
  setHeader(name: string, value: string): void;
}

/** 只需写流与结束流的最小响应面（不引入 express 类型依赖）。 */
interface StreamResponseLike {
  status(code: number): StreamResponseLike;
  setHeader(name: string, value: string): void;
  write(chunk: string): boolean;
  end(): void;
  on(event: string, listener: () => void): unknown;
  flushHeaders?(): void;
}

/** SSE 响应头。 */
const SSE_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ["Content-Type", "text/event-stream; charset=utf-8"],
  ["Cache-Control", "no-cache, no-transform"],
  ["Connection", "keep-alive"],
  // 关掉反向代理的缓冲，否则事件会被攒着一起发，流就退化成同步响应了。
  ["X-Accel-Buffering", "no"],
];

@Controller("v1/projects/:project_id/agents/:agent_id")
export class InvokeController {
  constructor(
    private readonly invokeUseCase: InvokeAgentUseCase,
    private readonly streamUseCase: StreamInvokeAgentUseCase,
  ) {}

  /**
   * 同步 / 异步调用。
   *
   * `options.async=true` 时返回**受理体**：`data` 恒为
   * `{task_id, status, poll_url}` 三项（stream-async §10.1）。
   */
  @Post("invoke")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:invoke")
  async invoke(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Body() body: unknown,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Res({ passthrough: true }) response: HeaderResponseLike,
  ): Promise<Envelope<Record<string, unknown>>> {
    const request = parseInvokeRequest(body, "sync");

    // C-70：幂等键走**请求头**；请求头缺失时才回落到请求体里的同名字段。
    const idempotencyKey = readIdempotencyKey(headers) ?? request.options?.idempotency_key;

    const result = await this.invokeUseCase.execute(
      {
        agent_id: agentId,
        capability: request.capability,
        input: request.input,
        options: {
          stream: request.options?.stream,
          async: request.options?.async,
          timeout_ms: request.options?.timeout_ms,
        },
        idempotency_key: idempotencyKey,
      },
      ctx,
    );

    const data: Record<string, unknown> =
      result.kind === "async"
        ? { task_id: result.task_id, status: result.status, poll_url: result.poll_url }
        : (result.data ?? {});

    // **平台路由开销**（M2-2 / C-152）：把测量值交给压测脚本取数。
    //
    // 只在**测得出**的时候写这个头：异步受理在请求内**不转发**，
    // 幂等重放也**没有发生**新的转发，两者都没有"网关入站 → 转发出去"这个窗口。
    // 缺头 = 未测量，**不得**当成 0。
    if (result.kind === "sync" && result.route_overhead_ms !== undefined) {
      response.setHeader("X-Platform-Route-Overhead-Ms", String(result.route_overhead_ms));
    }

    return successEnvelope<Record<string, unknown>>(data, {
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
    });
  }

  /**
   * 流式调用（`text/event-stream`）。
   *
   * 事件序列固定为 `start → (delta | ping)* → end | error`；
   * 每个事件都带 `trace_id` 与 `span_id`（C-09）。
   */
  @Post("invoke/stream")
  @HttpCode(200)
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("agent:invoke_stream")
  async stream(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Body() body: unknown,
    @Req() _request: unknown,
    @Res() response: StreamResponseLike,
  ): Promise<void> {
    const request = parseInvokeRequest(body, "stream");

    // 开流**之前**的失败（限流 / 选路 / `30007` / 体积）在这里抛出，
    // 由统一过滤器翻成正常的 HTTP 错误包络——响应头还没发出去。
    const outcome = await this.streamUseCase.execute(
      {
        agent_id: agentId,
        capability: request.capability,
        input: request.input,
        options: { timeout_ms: request.options?.timeout_ms },
      },
      ctx,
    );

    response.status(200);
    for (const [name, value] of SSE_HEADERS) {
      response.setHeader(name, value);
    }
    response.flushHeaders?.();

    // §5.1：客户端断开 → 取消上游请求 + 释放并发额度。
    // 判据是"响应**没有**正常结束"——正常收尾时 `close` 也会触发，
    // 那时候再取消就是"把已经跑完的调用再取消一遍"。
    let ended = false;
    let disconnected = false;
    response.on("close", () => {
      if (ended) {
        return;
      }
      disconnected = true;
      void outcome.cancel();
    });

    try {
      for await (const message of outcome.messages) {
        if (disconnected) {
          break;
        }
        response.write(formatSseMessage(message));
      }
    } catch {
      // 头已经发出去了，不能再变成 HTTP 错误包络——只能以 `error` 事件收尾。
      if (!disconnected) {
        response.write(
          formatSseMessage(protocolErrorEvent(ctx, request.capability, "流式传输中断")),
        );
      }
    } finally {
      ended = true;
      response.end();
    }
  }
}

/** 把一条平台事件序列化成 SSE 帧。 */
function formatSseMessage(message: StreamMessage): string {
  return `event: ${message.event}\ndata: ${JSON.stringify(message.data)}\n\n`;
}

/**
 * 平台补发的流内错误事件。
 *
 * 用 `30015`（流式协议违规）而不是 `50001`：客户端看到的是一个**没有正常收尾**
 * 的流，`30015` 的语义正是"SSE 事件序列违反契约"。
 */
function protocolErrorEvent(
  ctx: RequestContext,
  capability: string,
  reason: string,
): StreamMessage {
  return {
    event: "error",
    data: {
      trace_id: ctx.trace_id,
      span_id: newId("span"),
      code: ERROR_CODES.STREAM_PROTOCOL_VIOLATION,
      message: reason,
      capability,
    },
  };
}

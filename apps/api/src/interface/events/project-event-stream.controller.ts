/**
 * 项目实时事件流端点（SSE）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `streamEvents`（`text/event-stream`）、
 *     `Last-Event-ID` 请求头与 `event_types` 查询参数、`RealtimeEvent` schema；
 *   - `docs/contracts/api-index.md` §2.1 的 **A 类路径**（项目范围）与 §8 的
 *     `event:stream` 权限点；
 *   - `docs/security/rate-quota.md` §2 的 **D1**（项目级 QPS）与 **D3**
 *     （项目级并发 SSE 连接数上限 50）、规则 RQ-16（多维度命中取第一个）；
 *   - `docs/adr/0010-event-bus-and-outbox.md` 决策 7（至少一次投递 + 消费端幂等）；
 *   - `docs/platform/audit-events.md` 规则 **A-26**（消费端按 `event_id` 幂等）。
 *
 * ## 端点契约速览
 *
 * | operationId  | 路径                                     | 允许主体 | 权限点         |
 * | ------------ | ---------------------------------------- | -------- | -------------- |
 * | `streamEvents` | `GET /v1/projects/{project_id}/events/stream` | `user` | `event:stream` |
 *
 * ## SSE 的两个"不能"
 *
 * ① **开流之前**的所有失败都必须走正常 HTTP 错误包络——那时响应头还没发出，
 *    还能返回 4xx / 429。所以游标校验、D1 限流、D3 并发额度都在用例里
 *    **同步**做完。
 * ② **开流之后**的失败不能再变成 HTTP 错误——头已经发出去了。所以流内
 *    只用 SSE 注释帧（心跳）表达"还活着"，不用错误包络。
 *
 * ## 帧格式
 *
 * ```text
 * id: evt_01HZY…
 * data: {"event_id":"evt_01HZY…","event_type":"task.updated",…}
 *
 * ```
 *
 * **不带 `event:` 字段**——SSE 的默认事件名就是 `message`，而消费端
 * （`apps/console/src/api/events.ts`）按**默认**事件名收帧。写了 `event:`
 * 反而会让不认得这个名字的消费端丢弃帧。
 *
 * `id:` 是**断线续传游标**：客户端重连时把它放进 `Last-Event-ID` 请求头，
 * 服务端从**它之后**继续投递（A-24：至少一次，不是恰好一次）。
 *
 * 心跳是 `: ping` ——SSE **注释帧**，客户端解析器会直接忽略，
 * 所以它不产生事件，只证明连接还活着。
 */

import { Controller, Get, Headers, Query, Req, Res, UseGuards } from "@nestjs/common";
import type { RequestContext } from "@agentvisor/tenancy";

import type { RealtimeEvent } from "../../domain/events/realtime-event";
import { parseEventTypesFilter } from "../../domain/events/realtime-event";
import { ProjectEventStreamUseCase } from "../../application/events/project-event-stream.usecase";
import { AllowPrincipalTypes, AuthGuard } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";
import { PermissionGuard, RequirePermission } from "../http/permission.guard";
import { rejectUnknownKeys } from "../http/query";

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

/** 允许的查询参数。 */
const STREAM_QUERY_KEYS: readonly string[] = ["event_types"];

/** 把一条事件序列化成 SSE 帧（`id:` + `data:`，**不带** `event:`）。 */
export function formatRealtimeEventFrame(event: RealtimeEvent): string {
  return `id: ${event.event_id}\ndata: ${JSON.stringify(event)}\n\n`;
}

@Controller("v1/projects/:project_id/events")
export class ProjectEventStreamController {
  constructor(private readonly streamUseCase: ProjectEventStreamUseCase) {}

  /**
   * 打开项目事件流。
   *
   * `Last-Event-ID` 指向**上一条收到的事件 id**；服务端从**它之后**开始投递。
   * 游标不在本项目范围内（不存在、已过保留期、或属于别的项目）→ `10001`。
   */
  @Get("stream")
  @UseGuards(AuthGuard, PermissionGuard)
  @AllowPrincipalTypes("user")
  @RequirePermission("event:stream")
  async stream(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
    @Headers("last-event-id") lastEventId: string | undefined,
    @Req() _request: unknown,
    @Res() response: StreamResponseLike,
  ): Promise<void> {
    rejectUnknownKeys(query, STREAM_QUERY_KEYS, "未知查询参数");
    const eventTypes = parseEventTypesFilter(query["event_types"]);

    // 开流**之前**的失败（游标非法 / D1 限流 / D3 超额）在这里抛出，
    // 由统一过滤器翻成正常的 HTTP 错误包络——响应头还没发出去。
    const outcome = await this.streamUseCase.execute(
      {
        project_id: ctx.project_id,
        ...(eventTypes === undefined ? {} : { event_types: eventTypes }),
        ...(lastEventId === undefined || lastEventId.length === 0
          ? {}
          : { last_event_id: lastEventId }),
      },
      ctx,
    );

    response.status(200);
    for (const [name, value] of SSE_HEADERS) {
      response.setHeader(name, value);
    }
    response.flushHeaders?.();

    // 客户端断开 → 归还 D3 的并发额度。
    // 判据是"响应**没有**正常结束"——正常收尾时 `close` 也会触发，
    // 那时候再归还是"把已经还过的额度再还一次"。
    let ended = false;
    let disconnected = false;
    response.on("close", () => {
      if (ended) {
        return;
      }
      disconnected = true;
      void outcome.release();
    });

    try {
      for await (const item of outcome.events) {
        if (disconnected) {
          break;
        }
        if (item.kind === "keepalive") {
          response.write(": ping\n\n");
          continue;
        }
        response.write(formatRealtimeEventFrame(item.event));
      }
    } catch {
      // 头已经发出去了，不能再变成 HTTP 错误包络。
      // 只发一个注释帧：客户端的 SSE 解析器会忽略它，流就此结束。
      if (!disconnected) {
        response.write(": error\n\n");
      }
    } finally {
      ended = true;
      response.end();
    }
  }
}

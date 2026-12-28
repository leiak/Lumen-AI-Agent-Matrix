/**
 * 项目实时事件流的用例（`GET /v1/projects/{project_id}/events/stream`）。
 *
 * **契约依据**：
 *   - `docs/contracts/openapi.yaml` 的 `streamEvents`（`text/event-stream`）、
 *     `Last-Event-ID` 请求头与 `event_types` 查询参数；
 *   - `docs/contracts/api-index.md` §2.1 的 **A 类路径**（项目范围）与 §8 的
 *     `event:stream` 权限点；
 *   - `docs/security/rate-quota.md` §2 的 **D1**（项目级 QPS）与 **D3**
 *     （项目级并发 SSE 连接数上限 50）、规则 RQ-16（多维度命中取第一个）；
 *   - `docs/adr/0010-event-bus-and-outbox.md` 决策 7（至少一次投递 + 消费端幂等）；
 *   - `docs/platform/audit-events.md` 规则 **A-26**（消费端按 `event_id` 幂等）。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器（ES-10 / ES-11 / ES-12）。
 *
 * ## 事件流的三个"不能"
 *
 *   ① **开流之前**的失败必须走正常 HTTP 错误包络——那时响应头还没发出去，
 *      还能返回 4xx / 429。所以限流（D1）、并发额度（D3）、游标校验都在
 *      `execute` 里**同步**做完。
 *   ② **开流之后**的失败不能再变成 HTTP 错误——头已经发出去了。所以流内
 *      只用 SSE 注释帧（心跳）表达"还活着"，不用错误包络。
 *   ③ 事件**不保证严格有序**，但保证**至少一次**（A-24）：同一个 `event_id`
 *      可能到达多次，消费端按 `event_id` 幂等（A-26 / CV-36）。
 *
 * ## 断线续传靠**游标**，不靠偏移量
 *
 * `Last-Event-ID` 是**上一条收到的事件 id**。服务端拿它解析出
 * `(created_at, id)` 这个位置，再从**它之后**开始投递。
 * 用偏移量（第几条）续传是不成立的——保留期清理会让行号漂移，
 * 于是"续传"会变成"跳过一段"或"重放一段"。
 *
 * 游标**必须落在项目范围内**：别的项目的 `event_id` 拿过来续传，
 * 等于让调用方把别的项目的事件拉进自己的流里。找不到 → `10001`。
 *
 * ## 新连接从"现在"开始，不灌历史
 *
 * 没有 `Last-Event-ID` 的连接是**新订阅**：它只关心"从现在起发生了什么"。
 * 把保留期（默认 30 天）里的历史一次性灌给它，既慢又没有意义。
 * 水位线取**数据库时钟**（与应用时钟有偏差时，以数据库为准），
 * 并向前留 1 秒的安全余量——避免写入方的事务跨过水位线时丢事件。
 * 重复到达的事件由消费端按 `event_id` 去重（A-26）。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";
import type { InvocationCounter } from "@agentvisor/agent-runtime";

import { evaluateQuota, evaluateRateLimitCounted } from "../../domain/runtime/limits";
import type { RealtimeEvent, RealtimeEventType } from "../../domain/events/realtime-event";
import type { EventCursor, EventRepository } from "./event.repository";

/** 打开事件流的命令。 */
export interface ProjectEventStreamCommand {
  /** 项目 id（路径参数）。 */
  readonly project_id: string;
  /** 事件类型过滤；缺省 = 全部类型。 */
  readonly event_types?: readonly RealtimeEventType[];
  /** 断线续传游标（`Last-Event-ID` 请求头）。 */
  readonly last_event_id?: string;
}

/** 事件流上的一帧。 */
export type ProjectEventStreamItem =
  | { readonly kind: "event"; readonly event: RealtimeEvent }
  /** 心跳（空闲时发出的 SSE 注释帧，客户端据此判断连接还活着）。 */
  | { readonly kind: "keepalive" };

/** 打开事件流的结果。 */
export interface ProjectEventStreamOutcome {
  /** 事件帧序列。 */
  readonly events: AsyncIterable<ProjectEventStreamItem>;
  /**
   * 释放并发额度（D3）。
   *
   * **幂等**：连接正常结束、客户端断开、异常退出都要走它，重复调用安全。
   */
  readonly release: () => Promise<void>;
}

/** 事件流的可调参数。 */
export interface ProjectEventStreamOptions {
  /** D1 项目级 QPS（默认 100）。 */
  readonly projectQps: number;
  /** D3 项目级并发 SSE 连接数（默认 50）。 */
  readonly maxStreamConnections: number;
  /** 速率窗口（秒）。 */
  readonly rateWindowSeconds: number;
  /** 空转时的轮询间隔（毫秒）。 */
  readonly pollIntervalMs: number;
  /** 单批最多取多少条。 */
  readonly batchSize: number;
  /** 空闲多久发一次心跳（毫秒）。 */
  readonly keepAliveMs: number;
  /** 单条连接最长存活（毫秒）。 */
  readonly maxDurationMs: number;
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
  /** 休眠（测试可注入）。 */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** D3 并发流连接数的水位作用域键（RQ-11）。 */
function streamScope(ctx: RequestContext): string {
  return `tenant:${ctx.tenant_id}:project:${ctx.project_id}:stream_connections`;
}

/** 新连接水位线的安全余量（毫秒）。 */
const WATERMARK_SAFETY_MARGIN_MS = 1_000;

export class ProjectEventStreamUseCase {
  constructor(
    private readonly repository: EventRepository,
    private readonly counters: InvocationCounter,
    private readonly options: ProjectEventStreamOptions,
  ) {}

  /**
   * 打开一条项目事件流。
   *
   * 判定顺序（**顺序本身就是契约**，RQ-16）：
   *   ① 游标校验（`10001`）；
   *   ② D1 项目级 QPS（`10006`）；
   *   ③ D3 项目级并发流连接数（`40007`）。
   *
   * @throws PlatformError `10001` / `10006` / `40007`。
   */
  async execute(
    command: ProjectEventStreamCommand,
    ctx: RequestContext,
  ): Promise<ProjectEventStreamOutcome> {
    const now = this.options.now?.() ?? new Date();

    // ① 游标校验 -------------------------------------------------------
    // 先做它：游标不合法是**请求本身**的问题，与限流无关——
    // 而限流计数一旦计入就不会退回去，所以先判游标能少消耗一次额度。
    const cursor = await this.resolveCursor(command, ctx);

    // ② D1 项目级 QPS ---------------------------------------------------
    await this.assertProjectRate(ctx, now);

    // ③ D3 项目级并发流连接数 -------------------------------------------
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

    let released = false;
    const release = async (): Promise<void> => {
      if (released) {
        return;
      }
      released = true;
      await this.counters.decrementGauge(scope);
    };

    return {
      events: this.pump({
        ctx,
        projectId: command.project_id,
        eventTypes: command.event_types,
        cursor,
        release,
      }),
      release,
    };
  }

  /**
   * 解析断线续传游标。
   *
   * - 没有 `Last-Event-ID` → 新连接，从数据库时钟的水位线开始；
   * - 有 → 查它在本项目范围内的位置；查不到 → `10001`。
   */
  private async resolveCursor(
    command: ProjectEventStreamCommand,
    ctx: RequestContext,
  ): Promise<EventCursor | undefined> {
    const lastEventId = command.last_event_id;
    if (lastEventId === undefined || lastEventId === "") {
      return undefined;
    }
    const cursor = await this.repository.findEventCursor(ctx, command.project_id, lastEventId);
    if (cursor === null) {
      throw new PlatformError(ERROR_CODES.INVALID_PARAM, "Last-Event-ID 不是本项目范围内的事件", {
        field: "Last-Event-ID",
        reason: "游标必须是一个仍在本项目范围内、且未被保留期清理的事件 id",
      });
    }
    return cursor;
  }

  /**
   * 轮询泵：把发件箱里的事件按 `(created_at, id)` 顺序吐给消费方。
   *
   * ## 为什么是**轮询**而不是订阅
   *
   * 事件流的数据源是 `event_outbox`——一张**已经在库里**的事务发件箱。
   * 平台内部并没有"把 outbox 推给 SSE 连接"的那条管道（消息总线的消费者
   * 是另一条链路），所以这里直接按游标读库。
   *
   * 代价是**延迟 = 轮询间隔**；收益是**不需要新的基础设施**，
   * 而且读到的永远是**已提交**的事务——不会推出一条"业务还没落库"的事件。
   *
   * ## 为什么空转时要发心跳
   *
   * 中间的反向代理与负载均衡器通常有**空闲超时**（常见 30~60 秒）。
   * 一条安静的流会被它们悄悄掐掉，而客户端只看到"连接莫名断了"。
   * 定期发一个 SSE 注释帧（`: ping`）就能让连接保持"有流量"，
   * 而注释帧**不产生**事件（客户端的 SSE 解析器会忽略它）。
   */
  private async *pump(params: {
    readonly ctx: RequestContext;
    readonly projectId: string;
    readonly eventTypes: readonly RealtimeEventType[] | undefined;
    readonly cursor: EventCursor | undefined;
    readonly release: () => Promise<void>;
  }): AsyncGenerator<ProjectEventStreamItem> {
    const { ctx, projectId, eventTypes, release } = params;
    const now = this.options.now?.() ?? new Date();
    const sleep = this.options.sleep ?? defaultSleep;

    let cursor = params.cursor;
    // 新连接的水位线：数据库时钟 - 1 秒安全余量。
    let since =
      cursor === undefined
        ? shiftMilliseconds(
            await this.repository.currentTimestamp(ctx),
            -WATERMARK_SAFETY_MARGIN_MS,
          )
        : undefined;

    const deadline = now.getTime() + this.options.maxDurationMs;
    let lastEmitAt = now.getTime();

    try {
      while (this.currentTime() < deadline) {
        const rows = await this.repository.listProjectEvents(ctx, {
          project_id: projectId,
          limit: this.options.batchSize,
          ...(cursor === undefined ? {} : { after: cursor }),
          ...(since === undefined ? {} : { since }),
          ...(eventTypes === undefined ? {} : { event_types: eventTypes }),
        });

        if (rows.length > 0) {
          for (const row of rows) {
            cursor = { event_id: row.event_id, created_at: row.created_at };
            yield {
              kind: "event",
              event: {
                event_id: row.event_id,
                event_type: row.event_type,
                occurred_at: row.occurred_at,
                ...(row.trace_id === undefined ? {} : { trace_id: row.trace_id }),
                aggregate: { type: row.aggregate_type, id: row.aggregate_id },
                payload: row.payload,
              },
            };
          }
          // 已经有游标了，之后的翻页不再依赖水位线。
          since = undefined;
          lastEmitAt = this.currentTime();
          continue;
        }

        if (this.currentTime() - lastEmitAt >= this.options.keepAliveMs) {
          yield { kind: "keepalive" };
          lastEmitAt = this.currentTime();
        }
        await sleep(this.options.pollIntervalMs);
      }
    } finally {
      // 连接结束（正常到时 / 客户端断开 / 异常）都要归还 D3 的额度。
      await release();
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

  /** 当前时刻（毫秒）。 */
  private currentTime(): number {
    return (this.options.now?.() ?? new Date()).getTime();
  }
}

/** 默认休眠实现。 */
function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** 把 ISO 时间戳往前 / 后挪若干毫秒。 */
function shiftMilliseconds(iso: string, deltaMs: number): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) {
    return iso;
  }
  return new Date(parsed + deltaMs).toISOString();
}

/**
 * 内部 RPC 的**入向控制器**。
 *
 * 契约依据：
 *   - `docs/contracts/adapter-runtime.md` §2（端点）、§4（响应）、§6（错误口径）、
 *     §6.1（流没能建立 vs 流内失败）；
 *   - `docs/adr/0019-adapter-host-process-and-internal-rpc.md` §二（端点与认证）、§九（断言）。
 *
 * ## 为什么路径前缀带 `internal`
 *
 * 契约 §2：「它让'这条端点不对外'在**路径上**就能看出来，而不是只写在文档里。
 * 误把宿主暴露到公网时，网关侧的路径规则能一眼把它挑出来。」
 *
 * ## 为什么这个控制器**只**做路由与流控
 *
 * 工程规范 ES-10 / ES-11：接口层只做路由与鉴权；用例在应用层。
 * 这里的全部业务判断都在 {@link AdapterHostService} 里，控制器只负责
 * "把 HTTP 变成一次用例调用"与"把事件流变成 SSE"。
 */

import { Body, Controller, HttpCode, Post, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import type { AdapterEnvelope, AdapterStreamEvent } from "@agentvisor/adapter-sdk";

import { AdapterHostService } from "../application/adapter-host.service";
import { InternalTokenGuard } from "./internal-token.guard";

/** 内部 RPC 的根路径。 */
const INTERNAL_ROOT = "internal/adapter-runtime/v1";

@Controller(INTERNAL_ROOT)
@UseGuards(InternalTokenGuard)
export class AdapterRuntimeController {
  constructor(private readonly host: AdapterHostService) {}

  /**
   * 同步调用。
   *
   * **成功必有 200；失败必有非 2xx**（契约 §4.1 / C-12）——
   * 后者由异常过滤器按错误码推导状态，控制器不自己判。
   *
   * `@HttpCode(200)` 不是装饰：NestJS 对 `POST` 的**默认**状态码是 `201 Created`，
   * 而契约 §4.1 要求成功是 `200 OK`。这个端点是**调用**而不是**创建资源**，
   * `201` 会带上一个 `Location` 头的语义。
   */
  @Post("invoke")
  @HttpCode(200)
  async invoke(
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AdapterEnvelope> {
    const controller = new AbortController();
    // 调用方断开 → 中止上游调用。取消不是错误（契约 §7.3），
    // 上游不必为一个没人读的响应继续耗资源。
    response.on("close", () => controller.abort());
    return this.host.invoke(body, controller.signal);
  }

  /**
   * 流式调用（SSE）。
   *
   * **"流没能建立"与"流内失败"必须分开**（契约 §6.1）：
   *   - 前者（令牌无效 / 请求体非法 / Profile 未注册 / 能力开关关闭）
   *     → 抛错 → 过滤器落**非 2xx** + 包络；
   *   - 后者（能力闸门不通过 / 上游失败 / 超时）→ 流里以 `error` 事件收尾，
   *     而 HTTP 状态**已经**是 200（响应头一旦发出就改不了了）。
   */
  @Post("invoke/stream")
  async invokeStream(@Body() body: unknown, @Res() response: Response): Promise<void> {
    const controller = new AbortController();
    response.on("close", () => controller.abort());

    // 先建立流：失败 → 非 2xx（还没写过响应头，状态还能改）。
    const events = await this.host.openStream(body, controller.signal);

    response.status(200);
    response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    response.setHeader("Cache-Control", "no-cache");
    response.setHeader("Connection", "keep-alive");
    // 明确关掉反向代理的缓冲：否则 nginx 会把整条流攒起来一次性吐给客户端，
    // 流式就退化成了"一次性"（契约 §4.2 的事件序列仍然成立，但语义没了）。
    response.setHeader("X-Accel-Buffering", "no");
    response.flushHeaders();

    for await (const event of events) {
      response.write(formatSseEvent(event));
    }
    response.end();
  }
}

/**
 * 把一个事件序列化成 SSE 帧。
 *
 * 帧的形状与 [stream-async.md §3](../../../../docs/contracts/stream-async.md) 一致：
 * `event: <类型>` + `data: <JSON>` + 空行。
 */
function formatSseEvent(event: AdapterStreamEvent): string {
  return `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

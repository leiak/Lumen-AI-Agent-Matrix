/**
 * 请求元信息中间件。
 *
 * 职责只有三件，但每件都必须在**任何**业务代码之前完成：
 *
 *   ① 生成 `trace_id` / `request_id`，挂到 `req.requestMeta`；
 *   ② 回写响应头 `X-Platform-Trace-Id` / `X-Request-Id`
 *      （api-index §8.2：**全部**响应都要带）；
 *   ③ 决定要向下游传播的 `traceparent`（入站合法则沿用，否则生成）。
 *
 * 为什么放在中间件而不是控制器里：异常过滤器也需要 `trace_id` / `request_id`
 * 才能拼出失败包络——如果标识只在控制器里生成，**抛异常时就没有标识可填**，
 * 失败包络会退化成"字段集不恒定"（违反 C-18）。
 *
 * ## 它还是 **M2-2 平台路由开销**的"入站"打点处
 *
 * 中间件是请求进入平台网关的**第一站**，所以"网关入站时刻"
 * （`RequestMeta.received_at_ms`）必须在这里取（C-152 / OI-11）：
 * 平台在把请求**转发给智能体之前**再取一次时刻，两者相减就是
 * "网关入站 → 转发出去"的差值——**平台自己的开销**，不含智能体耗时。
 * 取晚了就把平台自己的处理时间**排除**在窗口之外，数字会偏小。
 *
 * 本文件**不依赖 express 的类型**（即使仓库装了 `@types/express`，本文件也不引入）：
 * 只声明用得到的最小结构，接口层因此可以在单元测试里用普通对象直接驱动。
 */

import { Injectable, type NestMiddleware } from "@nestjs/common";

import { buildRequestMeta, type RequestMeta } from "./request-meta";

/** express 的 `next` 回调签名（本地声明，不引入 `@types/express`）。 */
export type NextFunction = (error?: unknown) => void;

/** 最小请求结构：只要求能拿到请求头。 */
export interface HttpRequestLike {
  readonly headers: Record<string, string | string[] | undefined>;
  requestMeta?: RequestMeta;
}

/** 最小响应结构：只要求能设置状态码与响应头。 */
export interface HttpResponseLike {
  status(code: number): HttpResponseLike;
  setHeader(name: string, value: string): void;
}

/** 带 `requestMeta` 的请求。 */
export interface RequestWithMeta extends HttpRequestLike {
  requestMeta?: RequestMeta;
}

@Injectable()
export class RequestMetaMiddleware implements NestMiddleware {
  use(req: RequestWithMeta, res: HttpResponseLike, next: NextFunction): void {
    // **入站时刻在这里取**（`buildRequestMeta` 的第一步）——见文件头的说明。
    const meta = buildRequestMeta(req.headers);
    req.requestMeta = meta;
    res.setHeader("X-Platform-Trace-Id", meta.trace_id);
    res.setHeader("X-Request-Id", meta.request_id);
    next();
  }
}

/**
 * `@agentvisor/telemetry` —— 链路上下文与 `traceparent` 注入。
 *
 * 规则（C-09 / C-19）：
 *   - 平台内部链路标识统一为 `tr_<26 位 ULID>`；
 *   - **W3C `traceparent` 是唯一权威**，`X-Platform-Trace-Id` 只是镜像头；
 *   - 跨服务调用必须透传 `traceparent`。
 */

import { context, trace, type Context, type Span } from "@opentelemetry/api";
import type { TraceId } from "@agentvisor/protocol";

export type { TraceId };

/** W3C Trace Context 头名。 */
export const TRACEPARENT_HEADER = "traceparent";

/** 平台镜像头（**非权威**，只用于排障对齐）。 */
export const TRACE_ID_HEADER = "X-Platform-Trace-Id";

/** 镜像 `traceparent` 的平台链路标识。 */
export const TRACE_ID_MIRROR_HEADER = "X-Platform-Trace-Id";

export interface TraceContext {
  readonly trace_id: TraceId;
  readonly span_id: string;
  readonly traceparent: string;
}

/**
 * 从 OTel 上下文构造链路上下文；无活跃 span 时退化为空。
 *
 * `ctx` 默认取 `context.active()`；显式传入便于在**没有注册 ContextManager**
 * 的环境（如单测、脚本）里指定上下文。
 */
export function currentTraceContext(ctx: Context = context.active()): TraceContext | undefined {
  const span = trace.getSpan(ctx);
  const spanContext = span?.spanContext();
  if (!spanContext) return undefined;
  return {
    trace_id: spanContext.traceId,
    span_id: spanContext.spanId,
    traceparent: `00-${spanContext.traceId}-${spanContext.spanId}-01`,
  };
}

/** 构造请求头，把 `traceparent` 注入到出向调用。 */
export function injectTraceHeaders(
  headers: Record<string, string> = {},
  traceContext: TraceContext | undefined = currentTraceContext(),
): Record<string, string> {
  if (!traceContext) return headers;
  return {
    ...headers,
    [TRACEPARENT_HEADER]: traceContext.traceparent,
    [TRACE_ID_MIRROR_HEADER]: traceContext.trace_id,
  };
}

/** 在当前上下文内执行一段逻辑，span 名称由调用方给出。 */
export async function withSpan<T>(name: string, fn: (span: Span) => Promise<T>): Promise<T> {
  const tracer = trace.getTracer("@agentvisor/telemetry");
  return tracer.startActiveSpan(name, async (span) => {
    try {
      return await fn(span);
    } finally {
      span.end();
    }
  });
}

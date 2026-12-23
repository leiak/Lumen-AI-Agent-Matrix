import { context, trace, type Span, type SpanContext } from "@opentelemetry/api";
import {
  TRACE_ID_MIRROR_HEADER,
  TRACEPARENT_HEADER,
  currentTraceContext,
  injectTraceHeaders,
  withSpan,
} from "@agentvisor/telemetry";

const SPAN_CONTEXT: SpanContext = {
  traceId: "0af7651916cd43dd8448eb211c80319c",
  spanId: "b7ad6b7169203331",
  traceFlags: 1,
};

function fakeSpan(spanContext: SpanContext): Span {
  return {
    spanContext: () => spanContext,
    setAttribute: () => fakeSpan(spanContext),
    setAttributes: () => undefined,
    addEvent: () => undefined,
    addLink: () => undefined,
    addLinks: () => undefined,
    setStatus: () => undefined,
    updateName: () => undefined,
    end: () => undefined,
    isRecording: () => false,
    recordException: () => undefined,
  } as unknown as Span;
}

describe("常量", () => {
  it("traceparent 是 W3C 权威头名，镜像头另设一个", () => {
    expect(TRACEPARENT_HEADER).toBe("traceparent");
    expect(TRACE_ID_MIRROR_HEADER).toBe("X-Platform-Trace-Id");
  });
});

describe("currentTraceContext", () => {
  it("无活跃 span 时返回 undefined", () => {
    expect(currentTraceContext()).toBeUndefined();
  });

  it("有活跃 span 时构造 W3C traceparent", () => {
    const span = fakeSpan(SPAN_CONTEXT);
    const ctx = trace.setSpan(context.active(), span);
    const result = currentTraceContext(ctx);
    expect(result?.trace_id).toBe(SPAN_CONTEXT.traceId);
    expect(result?.span_id).toBe(SPAN_CONTEXT.spanId);
    expect(result?.traceparent).toBe(`00-${SPAN_CONTEXT.traceId}-${SPAN_CONTEXT.spanId}-01`);
  });
});

describe("injectTraceHeaders", () => {
  it("无链路上下文时原样返回入参", () => {
    const headers = { "Content-Type": "application/json" };
    expect(injectTraceHeaders(headers)).toEqual(headers);
  });

  it("注入 traceparent（权威）与平台镜像头", () => {
    const result = injectTraceHeaders(
      { a: "b" },
      {
        trace_id: "tr_1",
        span_id: "span_1",
        traceparent: "00-trace-span-01",
      },
    );
    expect(result["a"]).toBe("b");
    expect(result[TRACEPARENT_HEADER]).toBe("00-trace-span-01");
    expect(result[TRACE_ID_MIRROR_HEADER]).toBe("tr_1");
  });

  it("不修改调用方传入的对象", () => {
    const headers: Record<string, string> = { a: "b" };
    injectTraceHeaders(headers, { trace_id: "tr_1", span_id: "s", traceparent: "p" });
    expect(headers).toEqual({ a: "b" });
  });
});

describe("withSpan", () => {
  it("执行回调并返回其结果", async () => {
    const result = await withSpan("unit", async (span: Span) => {
      expect(span).toBeDefined();
      return 42;
    });
    expect(result).toBe(42);
  });

  it("回调抛错时错误向上抛出（span 仍会结束）", async () => {
    await expect(
      withSpan("unit", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  });
});

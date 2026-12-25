/**
 * 平台 → **适配器宿主**的内部 RPC 客户端（`adapted` 契约模式）。
 *
 * 契约依据：
 *   - `docs/contracts/adapter-runtime.md` §2（端点）、§3（请求体）、§4（响应）、
 *     §5（认证）、§6（错误口径）、§6.1（流没能建立 vs 流内失败）、§7（超时）；
 *   - `docs/contracts/adapter-contract.md` §4（双模式差异）、§7（超时与取消）；
 *   - `docs/adr/0019-adapter-host-process-and-internal-rpc.md` §二（端点与认证）、
 *     §五（内部 RPC 与 Agent 契约的边界）、§六（分流点）。
 *
 * 本文件属于 `infrastructure` 层：允许碰外部系统（ES-12），但**不含** SQL。
 *
 * ## 为什么它住在 `@agentvisor/agent-runtime` 而不是 `apps/api`
 *
 * `adapted` 模式有**两个**消费方：`apps/api`（同步 / 流式调用）与
 * `apps/worker-task`（异步任务执行）。客户端只放一份，两处直接复用；
 * 放两处就会出现"api 通了、worker 不通"这类不对称，且**不会编译报错**。
 *
 * ## 为什么它**不** import `@agentvisor/adapter-sdk`
 *
 * ES-14：垂直切片之间禁止互相依赖。`agent-runtime` 与 `adapter-sdk` 是两个
 * 平行的垂直切片。本客户端只说 HTTP + JSON——它连"Profile"是什么都不需要知道，
 * 那正是它作为**协议无关的传输层**应有的边界。
 *
 * ## 失败怎么分类（与 `native` 模式对齐）
 *
 * | 端点 | 宿主返回非 2xx 时                                    | 平台的分类                       |
 * | ---- | --------------------------------------------------- | -------------------------------- |
 * | 同步 | **返回**给应用层，由包络归一化判成业务错误          | 与 `native` 一致（`biz_error`）  |
 * | 流式 | **抛错**（带宿主的错误码）                          | "流没能建立"（契约 §6.1）         |
 *
 * 同步端点为什么不抛错：宿主的失败包络**就是平台包络**，应用层用同一套
 * `parseAgentEnvelope` 归一化它——与 `native` 模式共用同一条路径，
 * 分类口径（`biz_error` / `platform_error`）自然一致。
 *
 * 流式端点为什么抛错：流式端点的非 2xx 只表示"**流没能建立**"
 * （令牌无效 / 请求体非法 / Profile 未注册 / 能力开关关闭），
 * 这类失败**没有** SSE 事件流可归一化，必须由客户端把宿主包络里的码取出来抛。
 * 抛普通 `Error` 会被翻译成 `50002`，把"能力开关关闭"说成"依赖不可用"——
 * 排障方向完全错了。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import type {
  AdaptedAgentInvoker,
  AdaptedInvokeRequest,
  AdaptedInvokeResponse,
} from "../application/adapted-agent-invoker";
import type { OutboundStreamEvent } from "../application/outbound-agent.client";
import { type FetchLike, type FetchResponseLike } from "./http-outbound-agent.client";
import { parseSse, type ByteStreamLike } from "./sse";

/** 内部 RPC 的路径前缀（契约 §2）。 */
const INTERNAL_ROOT = "/internal/adapter-runtime/v1";

/**
 * 平台侧 HTTP 截止时间相对**生效超时**的宽限（毫秒）。
 *
 * 宿主自己掐表（生效超时），平台这一侧要**略晚**一点放弃——
 * 否则两边同时到点时，平台会先超时，宿主那一份 `30002 AGENT_TIMEOUT`
 * 就永远传不回来，调用方看到的是"平台超时"而不是"上游超时"。
 */
const DEFAULT_TIMEOUT_GRACE_MS = 1_000;

/** 客户端可调参数。 */
export interface AdapterRuntimeClientOptions {
  /** 宿主地址（如 `http://adapter-runtime:8080`）。 */
  readonly baseUrl: string;
  /** 内部令牌（`AUTH_INTERNAL_TOKEN`）。 */
  readonly internalToken: string;
  /** 注入的 fetch；缺省用 Node 内置的全局 `fetch`。 */
  readonly fetchImpl?: FetchLike;
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
  /** 宽限（毫秒）；缺省 1000。 */
  readonly timeoutGraceMs?: number;
}

/**
 * 平台 → 适配器宿主的内部 RPC 客户端。
 */
export class AdapterRuntimeClient implements AdaptedAgentInvoker {
  private readonly baseUrl: string;
  private readonly internalToken: string;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => Date;
  private readonly timeoutGraceMs: number;

  constructor(options: AdapterRuntimeClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.internalToken = options.internalToken;
    this.fetchImpl = options.fetchImpl ?? defaultFetch;
    this.now = options.now ?? (() => new Date());
    this.timeoutGraceMs = options.timeoutGraceMs ?? DEFAULT_TIMEOUT_GRACE_MS;
  }

  /**
   * 同步调用。
   *
   * **宿主返回非 2xx 时照样返回**（不抛错）：失败包络交给应用层的
   * `parseAgentEnvelope` 归一化，与 `native` 模式共用同一条路径。
   */
  async invoke(request: AdaptedInvokeRequest): Promise<AdaptedInvokeResponse> {
    const startedAt = this.now();
    const { controller, cleanup, timedOut } = this.beginRequest(request);

    try {
      const response = await this.fetchImpl(this.url("invoke"), {
        method: "POST",
        headers: this.buildHeaders(request),
        body: JSON.stringify(request),
        signal: controller.signal,
      });
      const body = await response.text();
      return {
        status: response.status,
        body,
        elapsed_ms: this.now().getTime() - startedAt.getTime(),
      };
    } catch (error) {
      throw this.translate(error, timedOut());
    } finally {
      cleanup();
    }
  }

  /**
   * 打开流式调用。
   *
   * 宿主的非 2xx 表示"**流没能建立**"（契约 §6.1）——此时**抛错**，
   * 并把宿主包络里的错误码带出来。
   */
  async openStream(request: AdaptedInvokeRequest): Promise<AsyncIterable<OutboundStreamEvent>> {
    const { controller, cleanup, timedOut } = this.beginRequest(request);

    let response: FetchResponseLike;
    try {
      response = await this.fetchImpl(this.url("invoke/stream"), {
        method: "POST",
        headers: { Accept: "text/event-stream", ...this.buildHeaders(request) },
        body: JSON.stringify(request),
        signal: controller.signal,
      });
    } catch (error) {
      cleanup();
      throw this.translate(error, timedOut());
    }

    if (response.status < 200 || response.status >= 300) {
      cleanup();
      const body = await response.text();
      throw envelopeError(body, response.status);
    }
    if (response.body === null) {
      cleanup();
      throw new Error("adapter runtime stream has no body");
    }

    const translate = (error: unknown): Error => this.translate(error, timedOut());
    return {
      async *[Symbol.asyncIterator](): AsyncIterator<OutboundStreamEvent> {
        try {
          for await (const event of parseSse(response.body as ByteStreamLike)) {
            yield event;
          }
        } catch (error) {
          throw translate(error);
        } finally {
          cleanup();
        }
      },
    };
  }

  // ------------------------------------------------------------------ 内部

  /** 端点 URL。 */
  private url(path: string): string {
    return `${this.baseUrl}${INTERNAL_ROOT}/${path}`;
  }

  /**
   * 组装请求头。
   *
   * `X-Platform-Trace-Id` / `X-Platform-Request-Id` **必须带**：
   * 宿主的失败包络优先用这两个头（令牌不对、请求体非法这两种失败
   * 还没走到解析请求体，只能从请求头拿到平台的标识）。
   * 两侧用同一套 id，排障时同一个故障才对得上号。
   */
  private buildHeaders(request: AdaptedInvokeRequest): Record<string, string> {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${this.internalToken}`,
      "X-Platform-Trace-Id": request.trace.trace_id,
      "X-Platform-Request-Id": request.trace.request_id,
    };
  }

  /**
   * 登记在途请求并挂上超时。
   *
   * 截止时间 = **生效超时 + 宽限**。生效超时由平台侧算好（见
   * `adapted-agent-invoker.ts`），宽限留给宿主回报 `30002` 的时间。
   */
  private beginRequest(request: AdaptedInvokeRequest): {
    readonly controller: AbortController;
    readonly cleanup: () => void;
    readonly timedOut: () => boolean;
  } {
    const controller = new AbortController();
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      controller.abort();
    }, request.options.timeout_ms + this.timeoutGraceMs);
    // 定时器不应拖住进程退出（Node 的 `Timeout.unref`）。
    const unref = (timer as unknown as { unref?: () => void }).unref;
    if (typeof unref === "function") {
      unref.call(timer);
    }
    return {
      controller,
      cleanup: () => {
        clearTimeout(timer);
      },
      timedOut: () => expired,
    };
  }

  /** 把传输层异常翻译成带明确语义的错误（应用层据此判 `30002` / `50002`）。 */
  private translate(error: unknown, timedOut: boolean): Error {
    if (error instanceof Error) {
      if (error.name === "AbortError") {
        return timedOut
          ? new Error("adapter runtime request timeout")
          : new Error("adapter runtime request aborted");
      }
      return error;
    }
    return new Error(String(error));
  }
}

/**
 * 把宿主的失败包络翻译成平台错误。
 *
 * 宿主包络里的 `code` **就是平台码**（同一份 `error-codes.yaml`），
 * 所以这里原样带出——"能力开关关闭"（`20015`）不会被说成"依赖不可用"。
 */
function envelopeError(body: string, status: number): PlatformError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "适配器宿主返回非法响应", {
      upstream_status: status,
    });
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "适配器宿主返回非法响应", {
      upstream_status: status,
    });
  }
  const source = parsed as Record<string, unknown>;
  const code = source["code"];
  if (typeof code !== "number" || !Number.isInteger(code)) {
    return new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "适配器宿主返回非法响应", {
      upstream_status: status,
    });
  }
  const message = typeof source["message"] === "string" ? source["message"] : "适配器宿主调用失败";
  const details = source["details"];
  return new PlatformError(
    code,
    message,
    details !== null && typeof details === "object" && !Array.isArray(details)
      ? { ...(details as Record<string, unknown>), upstream_status: status }
      : { upstream_status: status },
  );
}

/** 默认 fetch：Node 内置的全局 `fetch`。 */
const defaultFetch: FetchLike = async (url, init) => {
  const response = await fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
  });
  return response;
};

/**
 * `@agentvisor/adapter-sdk` —— Adapter 契约基类与**归一化**工具。
 *
 * 方向性硬约束（C-53 / ADR-0007）：
 *   **智能体 → 平台**方向允许 `200 + 非 0 code`；Adapter 负责把它归一化成
 *   平台包络。**平台 → 智能体**方向不存在这条豁免——
 *   "业务错误走 200"的豁免**只适用于智能体侧**。
 */

import { ERROR_CODES, type Envelope } from "@agentvisor/protocol";

/** Adapter 归一化后的结果。 */
export interface NormalizedResult<T> {
  readonly envelope: Envelope<T>;
  /** 智能体侧的原始业务码（用于排查与指标打标）。 */
  readonly upstreamCode: number;
  /** 智能体侧返回的 HTTP 状态码。 */
  readonly upstreamStatus: number;
}

/** Adapter 支持的协议画像。 */
export type AdapterProfile = "http-json" | "openai-compatible" | "mcp" | "grpc" | "mq";

export interface AdapterContext {
  readonly trace_id: string;
  readonly request_id: string;
}

/**
 * 把智能体侧的 `HTTP + body` 归一化成平台包络。
 *
 * 规则：
 *   - 上游 2xx 且 `code` 为 0/absent → 平台成功包络；
 *   - 上游 2xx 但 `code` 非 0 → 平台失败包络，**保留上游业务码的语义**；
 *   - 上游非 2xx → 平台失败包络，`details.upstream_status` 记录原始状态码。
 */
export function normalizeUpstreamResponse<T>(
  upstreamStatus: number,
  body: { readonly code?: number; readonly message?: string; readonly data?: T } | undefined,
  ctx: AdapterContext,
): NormalizedResult<T> {
  const upstreamCode = body?.code ?? ERROR_CODES.OK;
  const message = body?.message ?? "upstream error";

  if (upstreamStatus >= 200 && upstreamStatus < 300 && upstreamCode === ERROR_CODES.OK) {
    return {
      envelope: {
        code: ERROR_CODES.OK,
        message: "success",
        data: body?.data as T,
        trace_id: ctx.trace_id,
        request_id: ctx.request_id,
        timestamp: new Date().toISOString(),
      },
      upstreamCode,
      upstreamStatus,
    };
  }

  if (upstreamStatus >= 200 && upstreamStatus < 300) {
    return {
      envelope: {
        code: upstreamCode,
        message,
        data: null,
        trace_id: ctx.trace_id,
        request_id: ctx.request_id,
        timestamp: new Date().toISOString(),
      },
      upstreamCode,
      upstreamStatus,
    };
  }

  return {
    envelope: {
      code: ERROR_CODES.DEPENDENCY_UNAVAILABLE,
      message,
      data: null,
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
      timestamp: new Date().toISOString(),
      details: { upstream_status: upstreamStatus },
    },
    upstreamCode,
    upstreamStatus,
  };
}

/** Adapter 基类：子类只需实现 `invoke`。 */
export abstract class AdapterBase<TRequest, TResponse> {
  abstract readonly profile: AdapterProfile;

  /** 执行一次适配调用。 */
  abstract invoke(request: TRequest): Promise<{ readonly status: number; readonly body?: unknown }>;

  /** 调用 + 归一化。 */
  async call(request: TRequest, ctx: AdapterContext): Promise<NormalizedResult<TResponse>> {
    const raw = await this.invoke(request);
    const body = raw.body as { code?: number; message?: string; data?: TResponse } | undefined;
    return normalizeUpstreamResponse<TResponse>(raw.status, body, ctx);
  }
}

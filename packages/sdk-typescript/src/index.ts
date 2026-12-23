/**
 * `@agentvisor/sdk-typescript` —— 调用方 SDK。
 *
 * 依赖约束（ES-13）：只依赖 `@agentvisor/protocol`，
 * **不依赖** `db` / `tenancy` / `adapter-sdk` / 任何 `apps/*`。
 */

import { ERROR_CODES, type Envelope, type FailureEnvelope } from "@agentvisor/protocol";

export interface AgentVisorClientOptions {
  /** 平台 API 基址，例如 `https://api.agentvisor.dev`。 */
  readonly baseUrl: string;
  /** 平台签发的调用令牌。 */
  readonly token?: string;
  /** 请求超时（毫秒）。 */
  readonly timeoutMs?: number;
  /** 注入 fetch 实现（测试用）。 */
  readonly fetchImpl?: typeof fetch;
}

export interface InvokeRequest {
  readonly agent_id: string;
  readonly input: unknown;
  readonly idempotency_key?: string;
}

export class AgentVisorError extends Error {
  readonly code: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AgentVisorError";
    this.code = code;
    this.details = details;
  }
}

/** 平台 API 调用方。 */
export class AgentVisorClient {
  private readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AgentVisorClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** 调用一个智能体（同步）。 */
  async invoke(request: InvokeRequest): Promise<unknown> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.token) headers["Authorization"] = `Bearer ${this.token}`;
    if (request.idempotency_key) headers["Idempotency-Key"] = request.idempotency_key;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(
        `${this.baseUrl}/v1/projects/{project_id}/agents/${request.agent_id}/invocations`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ input: request.input }),
          signal: controller.signal,
        },
      );
      const envelope = (await response.json()) as Envelope<unknown>;
      if (envelope.code !== ERROR_CODES.OK) {
        const failure = envelope as FailureEnvelope;
        throw new AgentVisorError(failure.code, failure.message, failure.details);
      }
      return envelope.data;
    } finally {
      clearTimeout(timer);
    }
  }
}

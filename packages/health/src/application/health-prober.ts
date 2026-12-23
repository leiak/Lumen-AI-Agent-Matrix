/**
 * 健康探测端口。
 *
 * 注册链路在**请求内同步**完成健康检查（时序 ① 要点 7）：
 * 失败 → 期望态 `registering → draft` 退回，返回 `20008`（HTTP 503），
 * 且**本次响应不含任何凭证明文**。
 *
 * 探测是平台 → 智能体方向的**出向**调用，因此它拿到的是
 * `runtime.base_url + runtime.health_path`，而不是 Agent Key。
 */

import type { RequestContext } from "@agentvisor/tenancy";

/** 探测目标。 */
export interface ProbeTarget {
  readonly base_url: string;
  readonly health_path: string;
  /** 单次探测的超时（毫秒）。 */
  readonly timeout_ms: number;
}

/** 探测结果。 */
export interface ProbeResult {
  readonly healthy: boolean;
  /** HTTP 状态码（网络层失败时为 undefined）。 */
  readonly status: number | undefined;
  readonly latency_ms: number;
  /** 失败原因摘要（**不得**包含凭证明文）。 */
  readonly detail: string | undefined;
}

/** 健康探测端口。 */
export interface HealthProber {
  probe(ctx: RequestContext, target: ProbeTarget): Promise<ProbeResult>;
}

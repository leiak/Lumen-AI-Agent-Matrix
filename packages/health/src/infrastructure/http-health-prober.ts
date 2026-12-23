/**
 * HTTP 健康探测实现。
 *
 * 注册链路在**请求内同步**探测 `runtime.base_url + runtime.health_path`：
 * 失败 → 期望态退回 `draft` 并返回 `20008`（HTTP 503）。
 *
 * 探测是平台 → 智能体方向的**出向**调用。此时智能体还没拿到 Agent Key，
 * 因此**不带** `X-Agent-Key`——健康路径按 Manifest 声明的公开路径处理。
 *
 * 超时由调用方给定（用例取 `min(manifest.timeout_ms, 平台上限)`），
 * 这里用 `AbortSignal.timeout` 实现，不额外引入 HTTP 客户端依赖。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { HealthProber, ProbeResult, ProbeTarget } from "../application/health-prober";

/** 拼接 base_url 与 health_path（health_path 以 `/` 开头）。 */
export function joinHealthUrl(baseUrl: string, healthPath: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  const path = healthPath.startsWith("/") ? healthPath : `/${healthPath}`;
  return `${base}${path}`;
}

/** 从任意异常里取一段可读摘要（**不得**包含凭证明文）。 */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return "unknown_error";
}

export class HttpHealthProber implements HealthProber {
  async probe(_ctx: RequestContext, target: ProbeTarget): Promise<ProbeResult> {
    const url = joinHealthUrl(target.base_url, target.health_path);
    const startedAt = Date.now();

    let response: Response;
    try {
      response = await fetch(url, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(target.timeout_ms),
        headers: { accept: "application/json" },
      });
    } catch (error) {
      return {
        healthy: false,
        status: undefined,
        latency_ms: Date.now() - startedAt,
        detail: describeError(error),
      };
    }

    // 读掉响应体再判定，避免连接悬挂；健康路径的响应内容不参与判定。
    try {
      await response.text();
    } catch {
      // 读体失败不影响判定：状态码才是依据。
    }

    const latency = Date.now() - startedAt;
    const healthy = response.status >= 200 && response.status < 400;
    return {
      healthy,
      status: response.status,
      latency_ms: latency,
      detail: healthy ? undefined : `upstream_status_${response.status}`,
    };
  }
}

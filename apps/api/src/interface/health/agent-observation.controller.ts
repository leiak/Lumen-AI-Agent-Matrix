/**
 * 观测态端点：心跳上报 / 状态上报。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `heartbeat` / `reportStatus`、
 * `docs/contracts/api-index.md` §8（端点矩阵）、`docs/contracts/health-heartbeat.md` §2、
 * `docs/security/auth-security.md` §1.2（逐接口认证矩阵）。
 *
 * ## 端点契约速览
 *
 * | operationId   | 路径                                | 允许主体 | 权限点 | 备注                        |
 * | ------------- | ----------------------------------- | -------- | ------ | --------------------------- |
 * | `heartbeat`   | `POST /v1/agents/{agent_id}/heartbeat` | `agent` | —      | 路径**不含** `project_id`   |
 * | `reportStatus`| `POST /v1/agents/{agent_id}/status`    | `agent` | —      | 路径**不含** `project_id`   |
 *
 * ## 为什么这两个端点没有 `project_id`
 *
 * 智能体是**租户级目录对象**（C-06），它调平台时手里只有一把 Agent Key——
 * 这把 key 反查得到 `tenant_id` 与 `agent_id`，但**推不出** `project_id`
 * （同一个 agent 可以被部署到多个项目）。
 *
 * 所以这两个端点走的是「**智能体自持**」路径（api-index §3 的 B 类）：
 * 租户边界由**凭证反查**保证，**不经过项目边界**。
 * 因此 `ctx.project_id` 恒为空串 `""`（CT-51 / C-85），
 * 且任何按 `project_id` 过滤的查询必须**命中 0 行**（fail-closed）。
 *
 * ## 这两个端点**只写证据**
 *
 * 心跳与状态上报**不写** `agent_instances.health_status`——那是 Health Evaluator 的活
 * （CT-49 / C-08）。它们只追加证据行 + 刷新时间戳。
 */

import { Body, Controller, HttpCode, Param, Post, Req, UseGuards } from "@nestjs/common";
import { ERROR_CODES, PlatformError, successEnvelope, type Envelope } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { assertAgentScope } from "../../application/health/agent-scope";
import type { AuthenticatedPrincipal } from "../../application/auth/principal";
import type { HeartbeatCommand, HeartbeatResult } from "../../application/health/heartbeat.usecase";
import { RecordHeartbeatUseCase } from "../../application/health/heartbeat.usecase";
import type {
  StatusReportCommand,
  StatusReportResult,
} from "../../application/health/status-report.usecase";
import { RecordStatusReportUseCase } from "../../application/health/status-report.usecase";
import type { ObservedStatus } from "@agentvisor/health/domain";
import { AllowPrincipalTypes, AuthGuard, type AuthenticatedRequest } from "../auth/auth.guard";
import { Ctx } from "../http/ctx.decorator";

/** 心跳应答的 `data`。 */
export interface HeartbeatPayload {
  readonly instance_id: string;
  /** 下一次心跳的间隔（秒）。 */
  readonly next_heartbeat_in_sec: number;
  /** 平台侧时间（让智能体校正自己的时钟）。 */
  readonly server_time: string;
}

/** 状态上报应答的 `data`。 */
export interface StatusReportPayload {
  readonly instance_id: string;
  /** 平台侧时间。 */
  readonly server_time: string;
}

/** 状态取值闭集（**不含** `unknown`——没有信息就没有证据）。 */
const OBSERVED_STATUSES: readonly ObservedStatus[] = [
  "healthy",
  "degraded",
  "unhealthy",
  "unreachable",
];

/** 心跳指标允许的键（OpenAPI `HeartbeatRequest.metrics`，`additionalProperties: false`）。 */
const METRIC_KEYS = ["inflight", "qps", "memory_mb", "queue_depth"] as const;

/** 解析后的心跳请求体。 */
interface HeartbeatRequestBody {
  readonly instance_id: string;
  readonly status: ObservedStatus;
  readonly reason?: string;
  readonly metrics?: Record<string, number>;
  readonly timestamp?: string;
}

/** 解析后的状态上报请求体。 */
interface StatusReportRequestBody {
  readonly instance_id: string;
  readonly status: ObservedStatus;
  readonly reason?: string;
}

/** 抛 `10001 INVALID_PARAM`（带字段名与原因）。 */
function invalid(field: string, reason: string): PlatformError {
  return new PlatformError(ERROR_CODES.INVALID_PARAM, reason, { field, reason });
}

/** 断言 body 是 JSON 对象。 */
function requireObject(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw invalid("body", "请求体必须是 JSON 对象");
  }
  return body as Record<string, unknown>;
}

/** 拒绝未知字段（OpenAPI `additionalProperties: false` 必须真的生效）。 */
function rejectUnknownFields(record: Record<string, unknown>, allowed: readonly string[]): void {
  const unknownKeys = Object.keys(record).filter((key) => !allowed.includes(key));
  const unknownKey = unknownKeys[0];
  if (unknownKey !== undefined) {
    throw invalid(unknownKey, `未知字段：${unknownKeys.join("、")}`);
  }
}

/** 取必填的非空字符串。 */
function requireString(record: Record<string, unknown>, field: string): string {
  const value = record[field];
  if (typeof value !== "string" || value.length === 0) {
    throw invalid(field, "必填字段缺失或类型不合法");
  }
  return value;
}

/** 取可选字符串，并限制长度。 */
function optionalString(
  record: Record<string, unknown>,
  field: string,
  maxLength: number,
): string | undefined {
  const value = record[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw invalid(field, "类型不合法");
  }
  if (value.length > maxLength) {
    throw invalid(field, `长度不得超过 ${maxLength}`);
  }
  return value;
}

/** 取状态取值（闭集，不含 `unknown`）。 */
function requireStatus(record: Record<string, unknown>): ObservedStatus {
  const value = record["status"];
  if (typeof value !== "string" || !OBSERVED_STATUSES.includes(value as ObservedStatus)) {
    throw invalid("status", `取值必须是 ${OBSERVED_STATUSES.join(" / ")} 之一`);
  }
  return value as ObservedStatus;
}

/** 解析并校验心跳请求体。 */
export function parseHeartbeatRequest(body: unknown): HeartbeatRequestBody {
  const record = requireObject(body);
  rejectUnknownFields(record, ["instance_id", "status", "reason", "metrics", "timestamp"]);

  const instanceId = requireString(record, "instance_id");
  const status = requireStatus(record);
  const reason = optionalString(record, "reason", 512);
  const timestamp = optionalString(record, "timestamp", 64);
  if (timestamp !== undefined && Number.isNaN(new Date(timestamp).getTime())) {
    throw invalid("timestamp", "必须是 ISO-8601 时间");
  }

  let metrics: Record<string, number> | undefined;
  const rawMetrics = record["metrics"];
  if (rawMetrics !== undefined) {
    if (rawMetrics === null || typeof rawMetrics !== "object" || Array.isArray(rawMetrics)) {
      throw invalid("metrics", "必须是 JSON 对象");
    }
    const entries = Object.entries(rawMetrics as Record<string, unknown>);
    const unknownKey = entries.find(([key]) => !METRIC_KEYS.includes(key as never))?.[0];
    if (unknownKey !== undefined) {
      throw invalid(`metrics.${unknownKey}`, "未知指标");
    }
    metrics = {};
    for (const [key, value] of entries) {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        throw invalid(`metrics.${key}`, "必须是非负数");
      }
      metrics[key] = value;
    }
  }

  return {
    instance_id: instanceId,
    status,
    ...(reason === undefined ? {} : { reason }),
    ...(metrics === undefined ? {} : { metrics }),
    ...(timestamp === undefined ? {} : { timestamp }),
  };
}

/** 解析并校验状态上报请求体。 */
export function parseStatusReportRequest(body: unknown): StatusReportRequestBody {
  const record = requireObject(body);
  rejectUnknownFields(record, ["instance_id", "status", "reason"]);

  const instanceId = requireString(record, "instance_id");
  const status = requireStatus(record);
  const reason = optionalString(record, "reason", 512);

  return {
    instance_id: instanceId,
    status,
    ...(reason === undefined ? {} : { reason }),
  };
}

/** 取出已认证主体（Guard 已挂 `req.auth`）。 */
function requirePrincipal(request: AuthenticatedRequest): AuthenticatedPrincipal {
  const auth = request.auth;
  if (auth === undefined) {
    throw new PlatformError(ERROR_CODES.UNAUTHENTICATED, "未认证");
  }
  return auth.principal;
}

@Controller("v1/agents/:agent_id")
export class AgentObservationController {
  constructor(
    private readonly heartbeatUseCase: RecordHeartbeatUseCase,
    private readonly statusReportUseCase: RecordStatusReportUseCase,
  ) {}

  /**
   * 心跳上报。
   *
   * 允许主体只有 `agent`（AS-03：bootstrap key 不能用来心跳）。
   */
  @Post("heartbeat")
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @AllowPrincipalTypes("agent")
  async heartbeat(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<Envelope<HeartbeatPayload>> {
    const payload = parseHeartbeatRequest(body);
    const principal = requirePrincipal(request);
    // 以 key 反查出的 agent_id 为准；路径里的那个只作一致性校验（AS-07 / C-93）。
    assertAgentScope(principal, agentId);

    const command: HeartbeatCommand = {
      agent_id: principal.agent_id ?? agentId,
      instance_id: payload.instance_id,
      status: payload.status,
      ...(payload.reason === undefined ? {} : { reason: payload.reason }),
      ...(payload.metrics === undefined ? {} : { metrics: payload.metrics }),
      ...(payload.timestamp === undefined ? {} : { timestamp: payload.timestamp }),
    };
    const result: HeartbeatResult = await this.heartbeatUseCase.execute(command, ctx);

    return successEnvelope<HeartbeatPayload>(
      {
        instance_id: result.instance_id,
        next_heartbeat_in_sec: result.next_heartbeat_in_sec,
        server_time: result.server_time,
      },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }

  /** 状态上报。 */
  @Post("status")
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @AllowPrincipalTypes("agent")
  async reportStatus(
    @Ctx() ctx: RequestContext,
    @Param("agent_id") agentId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<Envelope<StatusReportPayload>> {
    const payload = parseStatusReportRequest(body);
    const principal = requirePrincipal(request);
    assertAgentScope(principal, agentId);

    const command: StatusReportCommand = {
      agent_id: principal.agent_id ?? agentId,
      instance_id: payload.instance_id,
      status: payload.status,
      ...(payload.reason === undefined ? {} : { reason: payload.reason }),
    };
    const result: StatusReportResult = await this.statusReportUseCase.execute(command, ctx);

    return successEnvelope<StatusReportPayload>(
      { instance_id: result.instance_id, server_time: result.server_time },
      { trace_id: ctx.trace_id, request_id: ctx.request_id },
    );
  }
}

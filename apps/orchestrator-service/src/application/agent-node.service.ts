/**
 * 编排 `agent` 节点的**应用服务**：选路 → 治理闸门 → 调用 → 归一化 → 落调用记录。
 *
 * 契约依据：
 *   - `docs/contracts/orchestration.md` §2.1（`agent` 节点的执行语义：
 *     O-05 存在性检查 → 灰度权重路由到**当前环境**的 `enabled` 部署 →
 *     命中结果写入 `call_records`（`call_kind='orchestration'`）→ 发起能力调用；
 *     `agent_id`/`version` 留空即走灰度路由）；
 *   - `docs/contracts/orchestration.md` §2.9（节点 `timeout_ms` 与
 *     Manifest `runtime.timeout_ms` 取更严格者）、§8.4（`30016` / `30017`）；
 *   - `docs/conflict-ledger.md` C-21（灰度加权随机）、C-107（候选集按能力收窄）；
 *   - `docs/contracts/error-codes.yaml` `30016 DANGEROUS_CAPABILITY_FORBIDDEN`
 *     （**执行期**治理拒绝，不是保存期）。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器（ES-10 / ES-11）。
 *
 * ## 为什么这里**不**复用 `apps/api` 的 `AgentInvocationService`
 *
 * ES-04 禁止 `apps/` 互相 import。但"出向调用的**缝**"（凭证解析、签名、
 * 归一化、包络口径）住在 `packages/agent-runtime`——那份**必须**共用。
 * 这里复用的是那一层，而不是 api 的**用例**：两者的选路条件不同
 * （api 按 `agent_id`，编排按 `agent_name` + 显式环境），
 * 超时语义不同（api 报 `30002`，编排要区分 `30017`）。
 *
 * ## 危险能力的闸门在**这里**
 *
 * ADR-0004 决策：`allow_dangerous` 是**治理语义**，由平台的节点执行器在
 * **运行期**判定，不是引擎概念。所以它落在本服务里——在**发起调用之前**，
 * 一次 HTTP 都不发。
 */

import { ERROR_CODES, PlatformError, newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";
import {
  assertAgentOutput,
  parseAgentEnvelope,
  resolveCallTimeout,
  selectDeployment,
  type CapabilityDeclaration,
  type InvocationRoute,
  type OutboundAgentClient,
  type OutboundAuth,
  type OutboundCredentialResolver,
  type OutboundInvokeRequest,
} from "@agentvisor/agent-runtime";

import type {
  OrchestrationCallOutcome,
  OrchestrationCallRecordRepository,
} from "./call-record.repository";
import type { OrchestrationTargetRepository } from "./orchestration-target.repository";

/** 一次 `agent` 节点调用的入参。 */
export interface AgentNodeRequest {
  readonly node_id: string;
  readonly agent_name: string;
  /** DSL 显式指定智能体时走**钉死**路由（不走灰度）。 */
  readonly agent_id: string | undefined;
  /** DSL 显式指定版本时走**钉死**路由。 */
  readonly version: string | undefined;
  readonly capability: string;
  readonly input: Record<string, unknown>;
  /** 危险能力必须显式放行（编排契约 §2.1）。 */
  readonly allow_dangerous: boolean;
  /** 节点自身的超时（毫秒）。 */
  readonly timeout_ms: number | undefined;
}

/** 一次 `agent` 节点调用的结论。 */
export interface AgentNodeOutcome {
  readonly status: "succeeded" | "failed";
  readonly output?: unknown;
  readonly error_code?: number;
  readonly error_message?: string;
}

/** 解析完成的调用目标。 */
interface ResolvedAgentTarget {
  readonly route: InvocationRoute;
  readonly capability: CapabilityDeclaration;
  /** 生效的单次调用超时（毫秒）。 */
  readonly timeout_ms: number;
  /** 超时来自谁：`caller` = 节点自己的 `timeout_ms`（→ `30017`）。 */
  readonly timeout_source: "caller" | "manifest" | "deployment" | "platform";
}

/** 编排 `agent` 节点的应用服务。 */
export class AgentNodeService {
  constructor(
    private readonly targets: OrchestrationTargetRepository,
    private readonly credentials: OutboundCredentialResolver,
    private readonly client: OutboundAgentClient,
    private readonly callRecords: OrchestrationCallRecordRepository,
  ) {}

  /**
   * 执行一次 `agent` 节点。
   *
   * **不抛错**：失败以 `{status:'failed', error_code, error_message}` 返回，
   * 由工作流把它写进执行态镜像（编排契约 §7：失败节点必须带 `error_code`）。
   */
  async execute(
    ctx: RequestContext,
    request: AgentNodeRequest,
    environmentId: string,
  ): Promise<AgentNodeOutcome> {
    let target: ResolvedAgentTarget;
    try {
      target = await this.resolve(ctx, request, environmentId);
    } catch (error) {
      // 选路阶段失败：连部署都没确定，**落不了**调用记录
      // （`call_records.deployment_id` 是 NOT NULL）。
      return toFailure(error);
    }

    const gate = this.checkDangerous(request, target);
    if (gate !== undefined) {
      await this.writeRecord(ctx, target, request, {
        result: "rejected",
        errorCode: gate.code,
        errorMessage: gate.message,
      });
      return { status: "failed", error_code: gate.code, error_message: gate.message };
    }

    return this.invoke(ctx, target, request);
  }

  /** 解析调用目标（钉死路由或灰度路由）。 */
  private async resolve(
    ctx: RequestContext,
    request: AgentNodeRequest,
    environmentId: string,
  ): Promise<ResolvedAgentTarget> {
    if (request.agent_id !== undefined && request.agent_id.length > 0) {
      return this.resolvePinned(ctx, request, environmentId);
    }
    return this.resolveByName(ctx, request, environmentId);
  }

  /** 灰度路由：按名字找智能体 → 候选集 → 加权随机。 */
  private async resolveByName(
    ctx: RequestContext,
    request: AgentNodeRequest,
    environmentId: string,
  ): Promise<ResolvedAgentTarget> {
    const scope = await this.targets.findAgent(ctx, request.agent_name, environmentId);
    if (scope === null) {
      throw new PlatformError(ERROR_CODES.AGENT_NOT_FOUND, "智能体不存在", {
        agent_name: request.agent_name,
        environment_id: environmentId,
      });
    }

    const candidates = await this.targets.listCandidates(
      ctx,
      request.agent_name,
      request.capability,
      environmentId,
    );
    this.assertRoutable(scope.agent_id, candidates.enabled_count, candidates.disabled_count);

    if (candidates.capable.length === 0) {
      throw new PlatformError(ERROR_CODES.CAPABILITY_NOT_FOUND, "能力未声明", {
        capability: request.capability,
        agent_name: request.agent_name,
      });
    }

    const selection = selectDeployment(candidates.capable, { agent_id: scope.agent_id });
    const route = candidates.capable.find((item) => item.deployment_id === selection.deployment_id);
    if (route === undefined) {
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "选路结果与候选集不一致", {
        agent_name: request.agent_name,
        deployment_id: selection.deployment_id,
      });
    }
    return this.complete(ctx, route, request);
  }

  /** 钉死路由：DSL 显式给了 `agent_id`（可带 `version`）时**不走灰度**。 */
  private async resolvePinned(
    ctx: RequestContext,
    request: AgentNodeRequest,
    environmentId: string,
  ): Promise<ResolvedAgentTarget> {
    const route = await this.targets.findPinnedDeployment(
      ctx,
      request.agent_id as string,
      request.version,
      environmentId,
    );
    if (route === null) {
      throw new PlatformError(ERROR_CODES.AGENT_NOT_FOUND, "智能体在该环境下没有可用的部署", {
        agent_id: request.agent_id,
        environment_id: environmentId,
      });
    }
    return this.complete(ctx, route, request);
  }

  /** 补齐能力声明与超时口径。 */
  private async complete(
    ctx: RequestContext,
    route: InvocationRoute,
    request: AgentNodeRequest,
  ): Promise<ResolvedAgentTarget> {
    const capability = await this.targets.findCapability(ctx, route.version_id, request.capability);
    if (capability === null) {
      throw new PlatformError(ERROR_CODES.CAPABILITY_NOT_FOUND, "能力未声明", {
        capability: request.capability,
        agent_name: request.agent_name,
        version_id: route.version_id,
      });
    }
    const resolved = resolveCallTimeout({
      manifest_timeout_ms: route.timeout_ms,
      options_timeout_ms: request.timeout_ms,
      deployment_timeout_ms: readDeploymentTimeout(route),
    });
    return {
      route,
      capability,
      timeout_ms: resolved.effective_ms,
      timeout_source: resolved.source,
    };
  }

  /** 可路由性闸门：`enabled` 为 0 时区分"被禁用"与"离线"。 */
  private assertRoutable(agentId: string, enabledCount: number, disabledCount: number): void {
    if (enabledCount > 0) {
      return;
    }
    if (disabledCount > 0) {
      throw new PlatformError(ERROR_CODES.AGENT_DISABLED, "智能体已禁用", { agent_id: agentId });
    }
    throw new PlatformError(ERROR_CODES.AGENT_OFFLINE, "智能体离线", { agent_id: agentId });
  }

  /**
   * 危险能力闸门（**执行期**治理拒绝，编排契约 §2.1 常见误用 ③）。
   *
   * @returns 通过时返回 `undefined`；被拦下时返回要落的错误。
   */
  private checkDangerous(
    request: AgentNodeRequest,
    target: ResolvedAgentTarget,
  ): { readonly code: number; readonly message: string } | undefined {
    if (!target.capability.dangerous || request.allow_dangerous) {
      return undefined;
    }
    return {
      code: ERROR_CODES.DANGEROUS_CAPABILITY_FORBIDDEN,
      message: `危险能力 ${request.capability} 需要在节点上显式置 allow_dangerous: true`,
    };
  }

  /** 发起调用并落调用记录。 */
  private async invoke(
    ctx: RequestContext,
    target: ResolvedAgentTarget,
    request: AgentNodeRequest,
  ): Promise<AgentNodeOutcome> {
    const callId = newId("call");
    const startedAt = new Date();

    let outbound: OutboundInvokeRequest;
    try {
      outbound = await this.prepare(ctx, target, request);
    } catch (error) {
      const failure = toFailure(error);
      await this.writeRecord(ctx, target, request, {
        result: "rejected",
        errorCode: failure.error_code,
        errorMessage: failure.error_message,
        callId,
        startedAt,
      });
      return failure;
    }

    let response;
    try {
      response = await this.client.invoke(outbound);
    } catch (error) {
      return this.onTransportError(ctx, target, request, error, callId, startedAt);
    }

    return this.onResponse(ctx, target, request, response, callId, startedAt);
  }

  /** 传输层失败（超时 / 连接错误）。 */
  private async onTransportError(
    ctx: RequestContext,
    target: ResolvedAgentTarget,
    request: AgentNodeRequest,
    error: unknown,
    callId: string,
    startedAt: Date,
  ): Promise<AgentNodeOutcome> {
    const timedOut = isTimeoutError(error);
    // 节点自己的 `timeout_ms` 到期 → `30017`（治理层，DSL 可调）；
    // 智能体自述的超时到期 → `30002`（传输层，要去查智能体）。
    const code =
      timedOut && target.timeout_source === "caller"
        ? ERROR_CODES.ORCHESTRATION_NODE_TIMEOUT
        : timedOut
          ? ERROR_CODES.AGENT_TIMEOUT
          : ERROR_CODES.DEPENDENCY_UNAVAILABLE;
    const message = timedOut ? "调用超时" : "智能体上游不可用";
    await this.writeRecord(ctx, target, request, {
      result: timedOut ? "timeout" : "platform_error",
      errorCode: code,
      errorMessage: message,
      callId,
      startedAt,
    });
    return {
      status: "failed",
      error_code: code,
      error_message:
        code === ERROR_CODES.ORCHESTRATION_NODE_TIMEOUT
          ? `节点 ${request.node_id} 超过 ${target.timeout_ms} 毫秒未完成`
          : message,
    };
  }

  /** 拿到响应之后：归一化包络 → 校验输出 → 落记录。 */
  private async onResponse(
    ctx: RequestContext,
    target: ResolvedAgentTarget,
    request: AgentNodeRequest,
    response: { readonly status: number; readonly body: string; readonly elapsed_ms: number },
    callId: string,
    startedAt: Date,
  ): Promise<AgentNodeOutcome> {
    const outcome = parseAgentEnvelope(response.body);

    if (outcome.kind === "malformed") {
      await this.writeRecord(ctx, target, request, {
        result: "platform_error",
        errorCode: ERROR_CODES.AGENT_BAD_RESPONSE,
        errorMessage: outcome.reason,
        callId,
        startedAt,
        upstreamStatus: response.status,
        elapsedMs: response.elapsed_ms,
      });
      return {
        status: "failed",
        error_code: ERROR_CODES.AGENT_BAD_RESPONSE,
        error_message: `智能体返回非法：${outcome.reason}`,
      };
    }

    if (outcome.kind === "biz_error") {
      await this.writeRecord(ctx, target, request, {
        result: "biz_error",
        bizCode: outcome.code,
        errorMessage: outcome.message,
        callId,
        startedAt,
        upstreamStatus: response.status,
        elapsedMs: response.elapsed_ms,
      });
      return {
        status: "failed",
        error_code: outcome.code,
        error_message: outcome.message,
      };
    }

    try {
      assertAgentOutput(outcome.envelope.data, target.capability.output_schema, request.capability);
    } catch (error) {
      const failure = toFailure(error);
      await this.writeRecord(ctx, target, request, {
        result: "platform_error",
        errorCode: failure.error_code,
        errorMessage: failure.error_message,
        callId,
        startedAt,
        upstreamStatus: response.status,
        elapsedMs: response.elapsed_ms,
      });
      return failure;
    }

    await this.writeRecord(ctx, target, request, {
      result: "success",
      callId,
      startedAt,
      upstreamStatus: response.status,
      elapsedMs: response.elapsed_ms,
      outputBytes: response.body.length,
    });

    return { status: "succeeded", output: outcome.envelope.data };
  }

  /** 组装出向请求（凭证解析 + 请求头）。 */
  private async prepare(
    ctx: RequestContext,
    target: ResolvedAgentTarget,
    request: AgentNodeRequest,
  ): Promise<OutboundInvokeRequest> {
    const auth = await this.resolveAuth(ctx, target.route);
    const body = JSON.stringify({ capability: request.capability, input: request.input });
    return {
      url: joinUrl(target.route.base_url, target.route.invoke_path),
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Platform-Request-Id": ctx.request_id,
        "X-Platform-Trace-Id": ctx.trace_id,
        "X-Platform-Agent-Id": target.route.agent_id,
        "X-Platform-Project-Id": ctx.project_id,
        "X-Platform-Environment": target.route.environment_name,
        "X-Platform-Capability": request.capability,
      },
      body,
      timeout_ms: target.timeout_ms,
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
      agent_id: target.route.agent_id,
      project_id: ctx.project_id,
      environment: target.route.environment_name,
      capability: request.capability,
      auth,
    };
  }

  /** 解析出向凭证。`auth.type=none` 不需要凭证；其余缺凭证 → `20003`。 */
  private async resolveAuth(ctx: RequestContext, route: InvocationRoute): Promise<OutboundAuth> {
    if (route.auth_type === "none") {
      return { type: "none", header_name: undefined, secret: undefined };
    }
    const resolved = await this.credentials.resolve(ctx, {
      agent_id: route.agent_id,
      auth_type: route.auth_type,
      secret_ref: route.secret_ref,
    });
    if (resolved === null || resolved.secret === undefined) {
      throw new PlatformError(ERROR_CODES.CREDENTIAL_INVALID, "出向凭证不可用", {
        direction: "outbound",
        agent_id: route.agent_id,
      });
    }
    return {
      type: resolved.type,
      header_name: resolved.header_name ?? route.auth_header,
      secret: resolved.secret,
    };
  }

  /** 落一条调用记录（`call_kind='orchestration'`）。 */
  private async writeRecord(
    ctx: RequestContext,
    target: ResolvedAgentTarget,
    request: AgentNodeRequest,
    input: {
      readonly result: OrchestrationCallOutcome;
      readonly errorCode?: number;
      readonly errorMessage?: string;
      readonly bizCode?: number;
      readonly upstreamStatus?: number;
      readonly elapsedMs?: number;
      readonly outputBytes?: number;
      readonly callId?: string;
      readonly startedAt?: Date;
    },
  ): Promise<void> {
    const startedAt = input.startedAt ?? new Date();
    const finishedAt = new Date();
    await this.callRecords.insert(ctx, {
      call_id: input.callId ?? newId("call"),
      tenant_id: ctx.tenant_id,
      project_id: ctx.project_id,
      environment_id: target.route.environment_id,
      deployment_id: target.route.deployment_id,
      agent_id: target.route.agent_id,
      version_id: target.route.version_id,
      capability: request.capability,
      caller_id: ctx.subject,
      call_kind: "orchestration",
      result: input.result,
      biz_code: input.bizCode,
      http_status: input.upstreamStatus,
      duration_ms: input.elapsedMs,
      hit_weight: target.route.weight,
      input_size: byteLength(JSON.stringify(request.input)),
      output_size: input.outputBytes,
      error_message: input.errorMessage,
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
      started_at: startedAt.toISOString(),
      finished_at: finishedAt.toISOString(),
      meta: {
        instance_id: target.route.instance_id,
        contract_mode: target.route.contract_mode,
        node_id: request.node_id,
      },
    });
  }
}

/** 部署级配置里的超时（`agent_deployments.config.timeout_ms`）。 */
function readDeploymentTimeout(route: InvocationRoute): number | undefined {
  const raw = route.config["timeout_ms"];
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

/** 拼接 base_url 与 invoke_path（避免出现双斜杠）。 */
function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}${suffix}`;
}

/** 字符串的 UTF-8 字节数（`call_records.input_size` / `output_size` 是**字节**）。 */
function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** 把异常翻译成节点失败结论。 */
function toFailure(error: unknown): AgentNodeOutcome {
  if (error instanceof PlatformError) {
    return {
      status: "failed",
      error_code: error.code,
      error_message: error.message,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return {
    status: "failed",
    error_code: ERROR_CODES.INTERNAL_ERROR,
    error_message: message,
  };
}

/** 判断传输层错误是不是超时。 */
function isTimeoutError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /timeout|timed out|ETIMEDOUT|AbortError/i.test(message);
}

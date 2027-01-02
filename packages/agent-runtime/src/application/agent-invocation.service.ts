/**
 * 出向调用的**应用服务**：选路 → 组装请求 → 调用 → 归一化 → 落调用记录。
 *
 * 契约依据：
 *   - `docs/contracts/stream-async.md` §1（三种交互形态）、§5.3（超时）；
 *   - `docs/contracts/response-envelope.md` §2 / §3（包络恒定 6 字段）；
 *   - `docs/conflict-ledger.md` C-12（平台侧失败必有非 2xx）、
 *     C-21（灰度命中记 `version_id` + `hit_weight`）、C-22（`call_records` 补字段）、
 *     C-53（**只有智能体 → 平台方向**允许 200 + 非 0 code）、C-107（候选集按能力收窄）、
 *     C-133（适配器宿主形态与内部 RPC 通道）；
 *   - `docs/security/auth-security.md` §6.3（平台 → 智能体的请求头）；
 *   - `docs/contracts/adapter-runtime.md`（内部 RPC 的请求体与响应）；
 *   - `docs/adr/0019-adapter-host-process-and-internal-rpc.md` §六（分流点）。
 *
 * 本文件属于 `application` 层：**不含** SQL、不含 NestJS 装饰器、
 * 不含 HTTP 客户端（工程规范 ES-10 / ES-11 / ES-12）。
 *
 * ## 为什么把"选路 + 调用 + 归一化 + 落记录"合成一个服务
 *
 * 同步调用、异步任务执行、流式调用**三者共用**同一段出向逻辑：
 * 同样的选路、同样的凭据注入、同样的包络归一化、同样的调用记录。
 * 拆成三份必然漂移——尤其"智能体 200 + 非 0 code 怎么算"这条规则，
 * 抄三遍就会出现三种口径。
 */

import { ERROR_CODES, PlatformError, newId } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import { assertAgentOutput, parseAgentEnvelope } from "../domain/agent-response";
import { effectiveCallTimeoutMs } from "../domain/call-timeout";
import { selectDeployment } from "../domain/deployment-router";
import type {
  OutboundAgentClient,
  OutboundInvokeRequest,
  OutboundStreamEvent,
} from "./outbound-agent.client";
import type { OutboundAuth, OutboundCredentialResolver } from "./outbound-credential";
import type {
  AdaptedAgentInvoker,
  AdaptedCredential,
  AdaptedInvokeRequest,
} from "./adapted-agent-invoker";
import type {
  CapabilityDeclaration,
  InvocationRoute,
  InvocationTargetRepository,
} from "./invocation.repository";
import { callAuditAction } from "./call-record.repository";
import type {
  CallKind,
  CallOutcome as CallRecordOutcome,
  CallAuditEvent,
  CallRecordRepository,
} from "./call-record.repository";

/** 解析完成的调用目标。 */
export interface ResolvedInvocation {
  readonly route: InvocationRoute;
  readonly capability: CapabilityDeclaration;
  /** 生效的单次调用超时（毫秒）。 */
  readonly timeout_ms: number;
}

/** 一次成功调用的结果。 */
export interface InvocationOutcome {
  /** `call_<26 位 ULID>`；异步执行器据此回填 `tasks.call_id`。 */
  readonly call_id: string;
  /** 归一化后的 `data`（智能体返回的业务结果）。 */
  readonly data: Record<string, unknown> | null;
  /** 智能体侧的 HTTP 状态码。 */
  readonly upstream_status: number;
  /** 端到端耗时（毫秒）。 */
  readonly elapsed_ms: number;
  /** 响应体字节数（写 `call_records.output_size`）。 */
  readonly output_bytes: number;
  /**
   * **平台路由开销**（毫秒）："网关入站 → 转发出去"的差值。
   *
   * 口径是 [里程碑 M2-2](./roadmap/milestones.md)：平台把请求**转发给智能体之前**
   * 的那一瞬间，减去请求**进入平台网关**的那一瞬间。这个窗口**不含**智能体自身耗时
   * （转发发生在智能体开始干活**之前**），所以它就是**平台自己的开销**。
   *
   * **可选**：没有入站请求的入口（后台任务执行器、编排里的 agent 节点）
   * **没有**"网关入站"这个时刻，也就**测不出**这个数字——
   * 缺省是"未测量"，**不得**当成 `0`（C-152 / OI-11）。
   */
  readonly route_overhead_ms?: number;
}

/** 调用参数。 */
export interface InvocationInput {
  readonly capability: string;
  readonly input: Record<string, unknown>;
  /** 请求里的 `options.timeout_ms`（缺省不额外收紧）。 */
  readonly timeout_ms?: number;
  /** 调用类型（C-60）。 */
  readonly call_kind: CallKind;
  /**
   * 取消关联键（流式 = `call_id`，异步 = `task_id`）。
   *
   * 实现用它记住在途请求，取消时按这个键中止（`native` 模式的取消机制）。
   */
  readonly cancel_key?: string;
}

/**
 * 一次"按**锁定部署**发起"的出向调用命令。
 *
 * 与任务切片的端口**结构上一致**（字段名、类型、可选性都相同），
 * 但**各自定义**：两个切片之间不互相 import（ES-14），靠结构化类型对上。
 */
export interface LockedInvocationCommand {
  /** 受理时选中的部署 ID（C-109：执行时不得重新灰度）。 */
  readonly deployment_id: string;
  /** 能力名。 */
  readonly capability: string;
  /** 业务入参。 */
  readonly input: Record<string, unknown>;
  /** 单次调用超时（毫秒）；缺省走路由自带的超时。 */
  readonly timeout_ms?: number;
  /** 取消关联键（异步 = `task_id`，C-42）。 */
  readonly cancel_key?: string;
}

/** 一次出向调用的结果（归一化之后）。 */
export interface LockedInvocationOutcome {
  readonly call_id: string;
  readonly data: Record<string, unknown> | null;
  readonly upstream_status: number;
  readonly elapsed_ms: number;
  readonly output_bytes: number;
}

export class AgentInvocationService {
  constructor(
    private readonly targets: InvocationTargetRepository,
    private readonly credentials: OutboundCredentialResolver,
    private readonly client: OutboundAgentClient,
    private readonly callRecords: CallRecordRepository,
    /**
     * `adapted` 模式的出向调用端口（平台 → 适配器宿主）。
     *
     * **可选**：没有装配它时，`adapted` 部署的调用一律 `20015`——
     * 这比"装配了但连不上"更早失败，也让没有 adapted 存量的部署
     * （绝大多数）不必引入这条依赖。
     */
    private readonly adapted?: AdaptedAgentInvoker,
    /**
     * 时钟（Unix 毫秒）；测试可注入。
     *
     * 它只服务**平台路由开销**这一个测量："转发出去"的时刻必须与
     * "网关入站"的时刻**同一个时钟**才有可比性——两个进程各取各的
     * `Date.now()`，差值里会混进两台机器的时钟偏移。
     */
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * 选路：解析出唯一的目标部署与能力声明。
   *
   * 判定顺序（**顺序本身就是契约**）：
   *   ① 智能体不存在 → `20013 AGENT_NOT_FOUND`（404）；
   *   ② 部署期望态是 `disabled` → `20014 AGENT_DISABLED`（403）；
   *   ③ 没有 `enabled` 部署 → `30001 AGENT_OFFLINE`（503）；
   *   ④ 没有候选声明该能力 → `30014 CAPABILITY_NOT_FOUND`（404）；
   *   ⑤ 灰度加权随机命中一条。
   *
   * @throws PlatformError `20013` / `20014` / `30001` / `30014`。
   */
  async resolve(
    ctx: RequestContext,
    agentId: string,
    capability: string,
    options: { readonly timeout_ms?: number } = {},
  ): Promise<ResolvedInvocation> {
    const scope = await this.targets.findAgentScope(ctx, agentId);
    if (scope === null) {
      throw new PlatformError(ERROR_CODES.AGENT_NOT_FOUND, "智能体不存在", {
        agent_id: agentId,
      });
    }

    const candidates = await this.targets.listCandidates(ctx, agentId, capability);

    if (candidates.enabled_count === 0) {
      if (candidates.disabled_count > 0) {
        // 部署被显式下线：这是"人为决定不再服务"，不是"临时不可达"。
        throw new PlatformError(ERROR_CODES.AGENT_DISABLED, "智能体已禁用", {
          agent_id: agentId,
        });
      }
      throw new PlatformError(ERROR_CODES.AGENT_OFFLINE, "智能体离线", {
        agent_id: agentId,
      });
    }

    if (candidates.capable.length === 0) {
      throw new PlatformError(ERROR_CODES.CAPABILITY_NOT_FOUND, "能力未声明", {
        capability,
        agent_id: agentId,
      });
    }

    const selection = selectDeployment(candidates.capable, { agent_id: agentId });
    const route = candidates.capable.find((item) => item.deployment_id === selection.deployment_id);
    if (route === undefined) {
      // 选路结果不在候选集里：仓储与领域层不一致，属于平台内部错误。
      throw new PlatformError(ERROR_CODES.INTERNAL_ERROR, "选路结果与候选集不一致", {
        agent_id: agentId,
        deployment_id: selection.deployment_id,
      });
    }

    const declaration = await this.targets.findCapability(ctx, route.version_id, capability);
    if (declaration === null) {
      // 候选集是按能力收窄的（C-107），走到这里说明仓储实现漏了过滤。
      throw new PlatformError(ERROR_CODES.CAPABILITY_NOT_FOUND, "能力未声明", {
        capability,
        agent_id: agentId,
        version_id: route.version_id,
      });
    }

    const timeoutMs = effectiveCallTimeoutMs({
      manifest_timeout_ms: route.timeout_ms,
      options_timeout_ms: options.timeout_ms,
      deployment_timeout_ms: readDeploymentTimeout(route),
    });

    return { route, capability: declaration, timeout_ms: timeoutMs };
  }

  /**
   * 按**锁定部署**发起一次出向调用（异步任务执行路径的唯一入口）。
   *
   * 异步任务在受理时已经选定了部署，执行时必须**沿用那一个**（C-109）：
   * 若在执行时重新走灰度，同一次任务可能被路由到另一个版本上。
   *
   * 本方法把"锁定部署 → 组装请求 → 调用 → 归一化 → 落调用记录"合成一步，
   * 让**任务切片**只看见纯数据的命令与结果，不必知道内部的路由形状——
   * 两个切片因此可以各自定义类型、靠结构化类型对上，而不必互相 import
   * （ES-14：垂直切片之间禁止互相依赖）。
   *
   * @throws PlatformError 部署不存在 / 能力未声明 / 智能体侧业务错误 / 传输层失败。
   */
  async invokeLocked(
    ctx: RequestContext,
    command: LockedInvocationCommand,
  ): Promise<LockedInvocationOutcome> {
    const resolved = await this.resolveDeployment(ctx, command.deployment_id, command.capability, {
      timeout_ms: command.timeout_ms,
    });

    const outcome = await this.execute(ctx, resolved, {
      capability: command.capability,
      input: command.input,
      timeout_ms: command.timeout_ms,
      call_kind: "async",
      cancel_key: command.cancel_key,
    });

    return {
      call_id: outcome.call_id,
      data: outcome.data,
      upstream_status: outcome.upstream_status,
      elapsed_ms: outcome.elapsed_ms,
      output_bytes: outcome.output_bytes,
    };
  }

  /**
   * 执行一次出向调用，并落一条 `call_records`。
   *
   * 调用记录**无论成败都写**——排查"为什么这次调用没记录"比"多写一条记录"贵得多。
   *
   * @throws PlatformError 智能体返回的业务错误 / 非法响应 / 输出不符 schema /
   *   传输层失败（超时、连接错误）。
   */
  async execute(
    ctx: RequestContext,
    resolved: ResolvedInvocation,
    payload: InvocationInput,
  ): Promise<InvocationOutcome> {
    const { route } = resolved;
    const callId = newId("call");
    const startedAt = new Date();

    let attempt: PreparedAttempt;
    try {
      attempt = await this.prepareAttempt(ctx, resolved, payload);
    } catch (error) {
      const platformError = toPlatformError(error);
      await this.writeRecord(ctx, {
        callId,
        route,
        payload,
        result: "rejected",
        errorCode: platformError.code,
        errorMessage: platformError.message,
        startedAt,
        finishedAt: new Date(),
        inputBytes: 0,
      });
      throw platformError;
    }
    const inputBytes = attempt.input_bytes;

    // **平台路由开销**（M2-2 / C-152）："网关入站 → 转发出去"的差值。
    //
    // 取点必须在这里——**转发出去之前**的最后一刻：
    //   ① 这个窗口**不含**智能体自身耗时（智能体还没开始干活）；
    //   ② 它**含**平台自己的全部路由工作（认证 / 限流 / 选路 / 凭据解析 / 组装请求）；
    //   ③ 它**不含**响应回来的那段——响应处理不是"路由开销"。
    //
    // 没有入站时刻（内部发起的调用）就**不产出**这个数字，缺省不是 `0`。
    const forwardedAtMs = this.now();
    const routeOverheadMs =
      ctx.received_at_ms === undefined ? undefined : forwardedAtMs - ctx.received_at_ms;

    let response: OutboundResponse;
    try {
      response = await attempt.send();
    } catch (error) {
      const platformError = toPlatformError(error, route, resolved.timeout_ms);
      await this.writeRecord(ctx, {
        callId,
        route,
        payload,
        result: platformError.code === ERROR_CODES.AGENT_TIMEOUT ? "timeout" : "platform_error",
        errorCode: platformError.code,
        errorMessage: platformError.message,
        startedAt,
        finishedAt: new Date(),
        inputBytes: inputBytes,
      });
      throw platformError;
    }

    const outcome = parseAgentEnvelope(response.body);

    if (outcome.kind === "malformed") {
      await this.writeRecord(ctx, {
        callId,
        route,
        payload,
        result: "platform_error",
        errorCode: ERROR_CODES.AGENT_BAD_RESPONSE,
        errorMessage: outcome.reason,
        startedAt,
        finishedAt: new Date(),
        upstreamStatus: response.status,
        inputBytes: inputBytes,
        rawExcerpt: outcome.raw_excerpt,
      });
      throw new PlatformError(ERROR_CODES.AGENT_BAD_RESPONSE, "智能体返回非法", {
        agent_id: route.agent_id,
        reason: outcome.reason,
        raw_excerpt: outcome.raw_excerpt,
      });
    }

    if (outcome.kind === "biz_error") {
      await this.writeRecord(ctx, {
        callId,
        route,
        payload,
        result: "biz_error",
        bizCode: outcome.code,
        upstreamStatus: response.status,
        startedAt,
        finishedAt: new Date(),
        elapsedMs: response.elapsed_ms,
        inputBytes: inputBytes,
      });
      // C-53 / C-12：智能体侧的业务错误，在平台侧**必须**是非 2xx。
      throw new PlatformError(outcome.code, outcome.message, {
        upstream_status: response.status,
      });
    }

    // 成功：校验输出 schema（M2-5）。
    try {
      assertAgentOutput(
        outcome.envelope.data,
        resolved.capability.output_schema,
        payload.capability,
      );
    } catch (error) {
      const platformError = toPlatformError(error);
      await this.writeRecord(ctx, {
        callId,
        route,
        payload,
        result: "platform_error",
        errorCode: platformError.code,
        errorMessage: platformError.message,
        startedAt,
        finishedAt: new Date(),
        upstreamStatus: response.status,
        inputBytes: inputBytes,
      });
      throw platformError;
    }

    await this.writeRecord(ctx, {
      callId,
      route,
      payload,
      result: "success",
      upstreamStatus: response.status,
      startedAt,
      finishedAt: new Date(),
      elapsedMs: response.elapsed_ms,
      inputBytes: inputBytes,
      outputBytes: response.body.length,
    });

    const data = outcome.envelope.data;
    return {
      call_id: callId,
      data:
        data !== null && typeof data === "object" && !Array.isArray(data)
          ? (data as Record<string, unknown>)
          : null,
      upstream_status: response.status,
      elapsed_ms: response.elapsed_ms,
      output_bytes: response.body.length,
      route_overhead_ms: routeOverheadMs,
    };
  }

  /**
   * 按**部署 ID**锁定调用目标（不走灰度选路）。
   *
   * 异步任务在受理时已经选定了部署，执行时必须**沿用那一个**（C-109）：
   * 若在执行时重新走灰度，同一次任务可能被路由到另一个版本上，
   * 受理时返回的 `deployment_id` 与实际执行的部署就对不上了。
   *
   * @throws PlatformError `20011`（部署不存在）/ `30014`（该版本未声明此能力）。
   */
  async resolveDeployment(
    ctx: RequestContext,
    deploymentId: string,
    capability: string,
    options: { readonly timeout_ms?: number } = {},
  ): Promise<ResolvedInvocation> {
    const route = await this.targets.findRoute(ctx, deploymentId);
    if (route === null) {
      throw new PlatformError(ERROR_CODES.DEPLOYMENT_NOT_FOUND, "部署不存在", {
        deployment_id: deploymentId,
      });
    }

    const declaration = await this.targets.findCapability(ctx, route.version_id, capability);
    if (declaration === null) {
      throw new PlatformError(ERROR_CODES.CAPABILITY_NOT_FOUND, "能力未声明", {
        capability,
        agent_id: route.agent_id,
        version_id: route.version_id,
      });
    }

    const timeoutMs = effectiveCallTimeoutMs({
      manifest_timeout_ms: route.timeout_ms,
      options_timeout_ms: options.timeout_ms,
      deployment_timeout_ms: readDeploymentTimeout(route),
    });

    return { route, capability: declaration, timeout_ms: timeoutMs };
  }

  /**
   * 组装出向请求（供流式调用复用）。
   *
   * 凭证解析与请求头拼装只在这里做一次——同步、异步、流式三条链路共用，
   * 否则"签名头什么时候加"会出现三种口径。
   */
  async prepare(
    ctx: RequestContext,
    resolved: ResolvedInvocation,
    payload: InvocationInput,
  ): Promise<OutboundInvokeRequest> {
    const auth = await this.resolveAuth(ctx, resolved.route);
    const body = JSON.stringify({ capability: payload.capability, input: payload.input });
    return this.buildRequest(ctx, resolved.route, payload, auth, body, resolved.timeout_ms);
  }

  /**
   * 打开一条流式调用（平台 → 智能体）。
   *
   * 走的是与同步调用**完全相同**的组装路径（同一份请求头、同一套凭证解析），
   * 只有"拿到的是一个事件流而不是一个响应体"这一点不同。
   *
   * @throws PlatformError 凭证不可用（`20003`）/ 上游不可达（`50002`）/ 超时（`30002`）。
   */
  async openStream(
    ctx: RequestContext,
    resolved: ResolvedInvocation,
    payload: InvocationInput,
  ): Promise<AsyncIterable<OutboundStreamEvent>> {
    if (resolved.route.contract_mode === "adapted") {
      // 凭证解析失败要**原样**抛出（`20003`），不能被翻译成 `50002`——
      // 所以组装放在 try 外面，与 `native` 分支的 `prepare` 位置一致。
      const request = await this.buildAdaptedRequest(ctx, resolved, payload, true);
      try {
        return await this.requireAdaptedInvoker().openStream(request);
      } catch (error) {
        throw toPlatformError(error, resolved.route, resolved.timeout_ms);
      }
    }
    const request = await this.prepare(ctx, resolved, payload);
    try {
      return await this.client.openStream(request);
    } catch (error) {
      throw toPlatformError(error, resolved.route, resolved.timeout_ms);
    }
  }

  /**
   * 向智能体投递流式取消信号（§5.1 客户端断开）。
   *
   * **尽力而为**：失败只告警不阻断，因此返回布尔值而不抛错。
   *
   * 这里**不解析凭证**：凭证已经失效时也要能取消——取消失败只影响"上游是否
   * 真的停下"，不该反过来把取消操作本身变成一次失败。
   */
  async cancelStream(
    ctx: RequestContext,
    resolved: ResolvedInvocation,
    streamId: string,
  ): Promise<boolean> {
    const headers: Record<string, string> = {
      "X-Platform-Request-Id": ctx.request_id,
      "X-Platform-Trace-Id": ctx.trace_id,
      "X-Platform-Agent-Id": resolved.route.agent_id,
    };
    try {
      return await this.client.cancelStream({
        url: joinUrl(resolved.route.base_url, resolved.route.invoke_path),
        headers,
        timeout_ms: resolved.timeout_ms,
        trace_id: ctx.trace_id,
        stream_id: streamId,
      });
    } catch {
      return false;
    }
  }

  /**
   * 向智能体投递任务取消信号（C-42）。
   *
   * 与流式取消同一套机制：尽力而为，失败只告警不阻断（§6.2）。
   */
  async cancel(
    ctx: RequestContext,
    resolved: ResolvedInvocation,
    taskId: string,
  ): Promise<boolean> {
    const headers: Record<string, string> = {
      "X-Platform-Request-Id": ctx.request_id,
      "X-Platform-Trace-Id": ctx.trace_id,
      "X-Platform-Agent-Id": resolved.route.agent_id,
    };
    try {
      return await this.client.cancel({
        url: joinUrl(resolved.route.base_url, resolved.route.invoke_path),
        headers,
        timeout_ms: resolved.timeout_ms,
        trace_id: ctx.trace_id,
        task_id: taskId,
      });
    } catch {
      return false;
    }
  }

  /**
   * 按接入模式准备一次出站尝试（`native` 直连 / `adapted` 走内部 RPC）。
   *
   * 分流点只有**这一处**（ADR-0019 §六）：两种模式的差异被压缩到
   * "用哪个发送器"，其余（归一化、输出校验、落记录）完全共用。
   *
   * 为什么不做成两个 `execute`：`adapted` 与 `native` 的**记录语义**必须
   * 完全一样（同样写 `call_records`、同样做输出 schema 校验）——
   * 抄一份就会出现"直调记了调用、适配没记"这类不对称。
   */
  private async prepareAttempt(
    ctx: RequestContext,
    resolved: ResolvedInvocation,
    payload: InvocationInput,
  ): Promise<PreparedAttempt> {
    if (resolved.route.contract_mode === "adapted") {
      return this.prepareAdapted(ctx, resolved, payload);
    }
    const request = await this.prepare(ctx, resolved, payload);
    return {
      input_bytes: byteLength(request.body),
      send: async () => {
        const response = await this.client.invoke(request);
        return {
          status: response.status,
          body: response.body,
          elapsed_ms: response.elapsed_ms,
        };
      },
    };
  }

  /** `adapted` 模式的出站尝试（内部 RPC）。 */
  private async prepareAdapted(
    ctx: RequestContext,
    resolved: ResolvedInvocation,
    payload: InvocationInput,
  ): Promise<PreparedAttempt> {
    const invoker = this.requireAdaptedInvoker();
    const request = await this.buildAdaptedRequest(ctx, resolved, payload, false);
    return {
      input_bytes: byteLength(JSON.stringify(request)),
      send: async () => {
        const response = await invoker.invoke(request);
        return {
          status: response.status,
          body: response.body,
          elapsed_ms: response.elapsed_ms,
        };
      },
    };
  }

  /**
   * 组装内部 RPC 的请求体（`docs/contracts/adapter-runtime.md` §3）。
   *
   * **它携带的是 Manifest `runtime` 段的快照**，不是 Manifest 本身——
   * 宿主只按这份快照出站，不理解 Manifest（契约 §3.2）。
   *
   * **超时在这里定稿**：`options.timeout_ms` 带的是 `resolved.timeout_ms`
   * （平台侧已算好的生效超时），不是 `payload.timeout_ms`（调用方原始的选项）。
   * 宿主把 `options.timeout_ms` 当唯一真源，两侧的超时口径因此**必然一致**——
   * 否则平台记的 `call_records.duration_ms` 会和宿主实际掐表的时间对不上。
   */
  private async buildAdaptedRequest(
    ctx: RequestContext,
    resolved: ResolvedInvocation,
    payload: InvocationInput,
    stream: boolean,
  ): Promise<AdaptedInvokeRequest> {
    const route = resolved.route;
    if (route.adapter_id === "") {
      // Manifest 校验期已经要求 `adapted` 必须声明 `runtime.adapter`；
      // 走到这里是数据被绕过了——报 `20015` 而不是让宿主去拒绝。
      throw new PlatformError(
        ERROR_CODES.CONTRACT_MODE_UNSUPPORTED,
        "adapted 模式未声明 runtime.adapter",
        { agent_id: route.agent_id },
      );
    }
    const auth = await this.resolveAuth(ctx, route);
    return {
      adapter: route.adapter_id,
      version: undefined,
      capability: payload.capability,
      input: payload.input,
      options: {
        stream,
        async: payload.call_kind === "async",
        // **生效超时由平台侧算好**（`resolved.timeout_ms` 已经把 Manifest、
        // 请求选项、部署配置三者取了 min）。宿主把它当唯一真源，不再自己算一遍。
        timeout_ms: resolved.timeout_ms,
      },
      runtime: {
        protocol: route.protocol,
        base_url: route.base_url,
        invoke_path: route.invoke_path,
        health_path: route.health_path,
        streaming: route.streaming,
        async_task: route.async_task,
        timeout_ms: route.timeout_ms,
      },
      adapter_config: route.adapter_config,
      credential: toAdaptedCredential(auth),
      scope: {
        tenant_id: ctx.tenant_id,
        project_id: ctx.project_id,
        environment: route.environment_name,
        agent_name: route.agent_name,
        agent_version: route.agent_version,
      },
      trace: {
        trace_id: ctx.trace_id,
        request_id: ctx.request_id,
        traceparent: ctx.traceparent,
      },
      cancel_key: payload.cancel_key,
    };
  }

  /** 取适配器宿主端口；没装配 → `20015`。 */
  private requireAdaptedInvoker(): AdaptedAgentInvoker {
    if (this.adapted === undefined) {
      throw new PlatformError(
        ERROR_CODES.CONTRACT_MODE_UNSUPPORTED,
        "adapted 模式未接入适配器宿主",
        { contract_mode: "adapted" },
      );
    }
    return this.adapted;
  }

  /** 解析出向凭证。`auth.type=none` 不需要凭证；其余类型缺凭证 → `20003`。 */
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
    // 请求头名来自 **Manifest**（`auth.header`）——凭证表本身不记录头名。
    // 解析器若已给出头名，以它的为准；否则用 Manifest 声明的。
    return {
      type: resolved.type,
      header_name: resolved.header_name ?? route.auth_header,
      secret: resolved.secret,
    };
  }

  /** 组装出向请求。 */
  private buildRequest(
    ctx: RequestContext,
    route: InvocationRoute,
    payload: InvocationInput,
    auth: OutboundAuth,
    body: string,
    timeoutMs: number,
  ): OutboundInvokeRequest {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Platform-Request-Id": ctx.request_id,
      "X-Platform-Trace-Id": ctx.trace_id,
      "X-Platform-Agent-Id": route.agent_id,
      "X-Platform-Project-Id": ctx.project_id,
      "X-Platform-Environment": route.environment_name,
      "X-Platform-Capability": payload.capability,
    };

    // 凭证头与签名由**实现**拼装（端口约定：实现负责最终请求头）——
    // 应用层只负责"凭证能不能拿到"（`20003`）与"要带哪把凭证"。
    return {
      url: joinUrl(route.base_url, route.invoke_path),
      method: "POST",
      headers,
      body,
      timeout_ms: timeoutMs,
      trace_id: ctx.trace_id,
      request_id: ctx.request_id,
      agent_id: route.agent_id,
      project_id: ctx.project_id,
      environment: route.environment_name,
      capability: payload.capability,
      cancel_key: payload.cancel_key,
      auth,
    };
  }

  /** 落一条调用记录。 */
  private async writeRecord(
    ctx: RequestContext,
    input: {
      readonly callId: string;
      readonly route: InvocationRoute;
      readonly payload: InvocationInput;
      readonly result: CallRecordOutcome;
      readonly bizCode?: number;
      readonly errorCode?: number;
      readonly errorMessage?: string;
      readonly upstreamStatus?: number;
      readonly elapsedMs?: number;
      readonly inputBytes?: number;
      readonly outputBytes?: number;
      readonly rawExcerpt?: string;
      readonly startedAt: Date;
      readonly finishedAt: Date;
    },
  ): Promise<void> {
    const meta: Record<string, unknown> = {
      instance_id: input.route.instance_id,
      contract_mode: input.route.contract_mode,
    };
    if (input.rawExcerpt !== undefined) {
      meta["raw_excerpt"] = input.rawExcerpt;
    }

    await this.callRecords.insert(
      ctx,
      {
        call_id: input.callId,
        tenant_id: ctx.tenant_id,
        project_id: ctx.project_id,
        environment_id: input.route.environment_id,
        deployment_id: input.route.deployment_id,
        agent_id: input.route.agent_id,
        version_id: input.route.version_id,
        capability: input.payload.capability,
        caller_id: ctx.subject,
        call_kind: input.payload.call_kind,
        result: input.result,
        biz_code: input.bizCode,
        http_status: input.upstreamStatus,
        duration_ms: input.elapsedMs,
        hit_weight: input.route.weight,
        input_size: input.inputBytes,
        output_size: input.outputBytes,
        error_message: input.errorMessage,
        trace_id: ctx.trace_id,
        request_id: ctx.request_id,
        started_at: input.startedAt.toISOString(),
        finished_at: input.finishedAt.toISOString(),
        meta,
      },
      // A-01 / A-03：调用链路 100% 写审计，且与调用记录**同事务**。
      [buildCallAudit(input)],
    );
  }
}

/**
 * 构造调用链路的审计事件（A-15）。
 *
 * 详情只写**元信息**——`call_kind` / `result` / `duration_ms` / `biz_code`，
 * **不写**输入输出正文：输入正文可能含合同全文、患者信息、业务机密，
 * 写进 `audit_events` 等于复制一份不受同等级管控的副本。
 *
 * 动作按调用类型分：`call_kind='debug'` → `agent.debug_invoke`，
 * 其余（同步 / 流式 / 异步 / 编排）→ `agent.invoke`。
 */
function buildCallAudit(input: {
  readonly callId: string;
  readonly payload: InvocationInput;
  readonly result: CallRecordOutcome;
  readonly bizCode?: number;
  readonly elapsedMs?: number;
}): CallAuditEvent {
  const detail: Record<string, unknown> = {
    call_kind: input.payload.call_kind,
    result: input.result,
  };
  if (input.elapsedMs !== undefined) {
    detail["duration_ms"] = input.elapsedMs;
  }
  if (input.bizCode !== undefined) {
    detail["biz_code"] = input.bizCode;
  }
  return {
    action: callAuditAction(input.payload.call_kind),
    resource_type: "call",
    resource_id: input.callId,
    detail,
  };
}

/**
 * 一次出站尝试（**两种模式共用**）。
 *
 * 把"组装"与"发送"拆开，是因为二者的失败口径不同：
 * 组装失败 = **平台侧**的问题（凭证不可用 → `20003`），记 `rejected`；
 * 发送失败 = **传输层**的问题（超时 / 不可达），记 `timeout` / `platform_error`。
 */
interface PreparedAttempt {
  /** 请求体字节数（写 `call_records.input_size`）。 */
  readonly input_bytes: number;
  /** 真正发出去。 */
  readonly send: () => Promise<OutboundResponse>;
}

/** 出站响应（两种模式归一后的**同一份**形状）。 */
interface OutboundResponse {
  readonly status: number;
  readonly body: string;
  readonly elapsed_ms: number;
}

/**
 * 把出向凭证翻译成内部 RPC 的凭证片段。
 *
 * 明文**只在这一次函数调用的栈上**存在：不进日志、不进审计、不进错误详情
 * （ES-61 / A-14 / SC-11）。
 */
function toAdaptedCredential(auth: OutboundAuth): AdaptedCredential {
  if (auth.type === "none") {
    return { type: "none" };
  }
  if (auth.type === "mtls") {
    // 客户端证书由**传输层**使用，不落请求头（adapter-sdk §凭证注入）。
    return { type: "mtls", value: auth.secret };
  }
  return { type: auth.type, header: auth.header_name, value: auth.secret };
}

/** 字符串的 UTF-8 字节数（`call_records.input_size` / `output_size` 是**字节**）。 */
function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** 部署级配置里的超时（`agent_deployments.config.timeout_ms`）。 */
function readDeploymentTimeout(route: InvocationRoute): number | undefined {
  const raw = route.config["timeout_ms"];
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

/** 拼接 base_url 与 invoke_path（避免出现双斜杠）。 */
export function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}${suffix}`;
}

/** 把传输层异常翻译成平台错误（`30002` 超时 / `50002` 依赖不可用）。 */
function toPlatformError(
  error: unknown,
  route?: InvocationRoute,
  timeoutMs?: number,
): PlatformError {
  if (error instanceof PlatformError) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/timeout|timed out|ETIMEDOUT/i.test(message)) {
    return new PlatformError(ERROR_CODES.AGENT_TIMEOUT, "调用超时", {
      agent_id: route?.agent_id,
      timeout_ms: timeoutMs,
    });
  }
  return new PlatformError(ERROR_CODES.DEPENDENCY_UNAVAILABLE, "智能体上游不可用", {
    dependency: route?.base_url,
    reason: message,
  });
}
